import type { Db, Queryable, Tx } from '../db.js';
import { withTx } from '../db.js';
import { addDays, addInterval, fcfa, frDate, HttpError, token } from '../util.js';
import { priceUsage, type ChargeModel } from './pricing.js';
import { enqueueWebhook } from './webhooks.js';
import { notify, payLink, templates } from './notifier.js';

type Interval = 'weekly' | 'monthly' | 'yearly';

export interface InvoiceLineInput {
  kind: 'subscription' | 'usage' | 'one_off';
  description: string;
  quantity: number;
  amount: number;
}

const INTERVAL_FR: Record<Interval, string> = { weekly: 'hebdomadaire', monthly: 'mensuel', yearly: 'annuel' };

/** Crée une facture finalisée (numérotation continue par marchand). Renvoie null si le total est nul. */
export async function createInvoice(
  tx: Tx,
  p: {
    orgId: string;
    customerId: string;
    subscriptionId: string | null;
    periodStart: Date | null;
    periodEnd: Date | null;
    lines: InvoiceLineInput[];
    now: Date;
  },
) {
  const lines = p.lines.filter((l) => l.amount > 0);
  const total = lines.reduce((s, l) => s + Math.round(l.amount), 0);
  if (total <= 0) return null;

  // Verrou de la ligne marchand -> numérotation sans trou ni doublon
  const { rows: orgRows } = await tx.query(
    `UPDATE organizations SET invoice_seq = invoice_seq + 1 WHERE id = $1
     RETURNING name, invoice_prefix, invoice_seq, net_payment_days`,
    [p.orgId],
  );
  const org = orgRows[0];
  const number = `${org.invoice_prefix}-${p.now.getUTCFullYear()}-${String(org.invoice_seq).padStart(6, '0')}`;
  const due = addDays(p.now, org.net_payment_days);
  const payToken = token('', 18);

  const { rows } = await tx.query(
    `INSERT INTO invoices (org_id, customer_id, subscription_id, number, status, period_start, period_end, total, issued_at, due_date, pay_token)
     VALUES ($1,$2,$3,$4,'finalized',$5,$6,$7,$8,$9,$10) RETURNING *`,
    [p.orgId, p.customerId, p.subscriptionId, number, p.periodStart, p.periodEnd, total, p.now, due, payToken],
  );
  const invoice = rows[0];
  for (const l of lines) {
    await tx.query(
      `INSERT INTO invoice_lines (invoice_id, kind, description, quantity, amount) VALUES ($1,$2,$3,$4,$5)`,
      [invoice.id, l.kind, l.description, l.quantity, Math.round(l.amount)],
    );
  }

  const { rows: custRows } = await tx.query('SELECT * FROM customers WHERE id = $1', [p.customerId]);
  const customer = custRows[0];
  await enqueueWebhook(tx, p.orgId, 'invoice.created', { invoice: serializeInvoice(invoice), lines });
  await notify(tx, {
    orgId: p.orgId,
    customerId: customer.id,
    invoiceId: invoice.id,
    recipient: customer,
    text: templates.invoiceIssued(org.name, customer.name, number, total, due, payLink(payToken)),
  });
  return invoice;
}

export function serializeInvoice(i: any) {
  return {
    id: i.id,
    number: i.number,
    status: i.status,
    customer_id: i.customer_id,
    subscription_id: i.subscription_id,
    total: i.total,
    currency: i.currency,
    period_start: i.period_start,
    period_end: i.period_end,
    issued_at: i.issued_at,
    due_date: i.due_date,
    paid_at: i.paid_at,
    payment_url: payLink(i.pay_token),
  };
}

/** Quantité agrégée d'une métrique sur [from, to). */
export async function aggregateUsage(
  q: Queryable,
  subscriptionId: string,
  metric: { code: string; aggregation: string; field_name: string | null },
  from: Date,
  to: Date,
): Promise<number> {
  const field = metric.field_name ?? '';
  const expr =
    metric.aggregation === 'count'
      ? 'COUNT(*)'
      : metric.aggregation === 'sum'
        ? `COALESCE(SUM((properties->>$5)::numeric), 0)`
        : metric.aggregation === 'max'
          ? `COALESCE(MAX((properties->>$5)::numeric), 0)`
          : `COUNT(DISTINCT properties->>$5)`;
  const params: unknown[] = [subscriptionId, metric.code, from, to];
  if (metric.aggregation !== 'count') params.push(field);
  const { rows } = await q.query(
    `SELECT ${expr} AS qty FROM events WHERE subscription_id = $1 AND code = $2 AND timestamp >= $3 AND timestamp < $4`,
    params,
  );
  return Number(rows[0].qty ?? 0);
}

async function usageLines(q: Queryable, sub: any, from: Date, to: Date): Promise<InvoiceLineInput[]> {
  const { rows: charges } = await q.query(
    `SELECT c.model, c.properties, m.code, m.name, m.aggregation, m.field_name
       FROM charges c JOIN billable_metrics m ON m.id = c.billable_metric_id
      WHERE c.plan_id = $1`,
    [sub.plan_id],
  );
  const out: InvoiceLineInput[] = [];
  for (const c of charges) {
    const qty = await aggregateUsage(q, sub.id, c, from, to);
    const amount = priceUsage(c.model as ChargeModel, c.properties, qty);
    out.push({ kind: 'usage', description: `${c.name} (${qty} unité(s))`, quantity: qty, amount });
  }
  return out;
}

function fixedLine(plan: any, from: Date, to: Date): InvoiceLineInput {
  return {
    kind: 'subscription',
    description: `Abonnement ${INTERVAL_FR[plan.interval as Interval]} « ${plan.name} » du ${frDate(from)} au ${frDate(to)}`,
    quantity: 1,
    amount: plan.amount,
  };
}

export async function createSubscription(
  db: Db,
  orgId: string,
  input: { customerExternalId: string; planCode: string; externalId: string; startedAt?: Date },
  now = new Date(),
) {
  return withTx(db, async (tx) => {
    const { rows: c } = await tx.query('SELECT * FROM customers WHERE org_id=$1 AND external_id=$2', [orgId, input.customerExternalId]);
    if (!c[0]) throw new HttpError(404, `Client introuvable : ${input.customerExternalId}`, 'customer_not_found');
    const { rows: p } = await tx.query('SELECT * FROM plans WHERE org_id=$1 AND code=$2', [orgId, input.planCode]);
    if (!p[0]) throw new HttpError(404, `Plan introuvable : ${input.planCode}`, 'plan_not_found');
    const plan = p[0];
    const start = input.startedAt ?? now;
    const trialEnd = plan.trial_days > 0 ? addDays(start, plan.trial_days) : null;
    const periodEnd = trialEnd ?? addInterval(start, plan.interval);

    const { rows } = await tx
      .query(
        `INSERT INTO subscriptions (org_id, customer_id, plan_id, external_id, status, started_at, trial_ends_at, current_period_start, current_period_end)
         VALUES ($1,$2,$3,$4,'active',$5,$6,$5,$7) RETURNING *`,
        [orgId, c[0].id, plan.id, input.externalId, start, trialEnd, periodEnd],
      )
      .catch((e) => {
        if (e.code === '23505') throw new HttpError(409, `Abonnement déjà existant : ${input.externalId}`, 'already_exists');
        throw e;
      });
    const sub = rows[0];

    // Paiement d'avance sans période d'essai : facture immédiate de la première période
    if (plan.pay_in_advance && !trialEnd) {
      await createInvoice(tx, {
        orgId,
        customerId: c[0].id,
        subscriptionId: sub.id,
        periodStart: start,
        periodEnd,
        lines: [fixedLine(plan, start, periodEnd)],
        now,
      });
    }
    await enqueueWebhook(tx, orgId, 'subscription.created', { subscription: sub });
    return sub;
  });
}

/**
 * Clôture une période échue d'un abonnement verrouillé et facture :
 *  - l'usage de la période écoulée,
 *  - le forfait de la période suivante (paiement d'avance) ou de la période écoulée (à terme échu, hors essai).
 */
async function closePeriod(tx: Tx, sub: any, plan: any, now: Date) {
  const ps = new Date(sub.current_period_start);
  const pe = new Date(sub.current_period_end);
  const next = addInterval(pe, plan.interval);
  const wasTrial = sub.trial_ends_at && pe.getTime() <= new Date(sub.trial_ends_at).getTime();

  const lines: InvoiceLineInput[] = [];
  let keyStart = ps;
  let keyEnd = pe;
  if (plan.pay_in_advance) {
    lines.push(fixedLine(plan, pe, next));
    keyStart = pe;
    keyEnd = next;
  } else if (!wasTrial) {
    lines.push(fixedLine(plan, ps, pe));
  }
  lines.push(...(await usageLines(tx, sub, ps, pe)));

  await createInvoice(tx, {
    orgId: sub.org_id,
    customerId: sub.customer_id,
    subscriptionId: sub.id,
    periodStart: keyStart,
    periodEnd: keyEnd,
    lines,
    now,
  });
  await tx.query('UPDATE subscriptions SET current_period_start=$2, current_period_end=$3 WHERE id=$1', [sub.id, pe, next]);
  return { ...sub, current_period_start: pe, current_period_end: next };
}

/** Cycle de facturation : traite tous les abonnements arrivés à échéance (rattrapage inclus). */
export async function runBilling(db: Db, now = new Date(), orgId?: string): Promise<number> {
  const { rows: due } = await db.query(
    `SELECT id FROM subscriptions WHERE status <> 'canceled' AND current_period_end <= $1 ${orgId ? 'AND org_id = $2' : ''}`,
    orgId ? [now, orgId] : [now],
  );
  let periods = 0;
  for (const { id } of due) {
    periods += await withTx(db, async (tx) => {
      const { rows } = await tx.query(
        `SELECT * FROM subscriptions WHERE id=$1 AND status <> 'canceled' AND current_period_end <= $2 FOR UPDATE SKIP LOCKED`,
        [id, now],
      );
      if (!rows[0]) return 0;
      const { rows: p } = await tx.query('SELECT * FROM plans WHERE id=$1', [rows[0].plan_id]);
      let sub = rows[0];
      let n = 0;
      while (new Date(sub.current_period_end).getTime() <= now.getTime() && n < 120) {
        sub = await closePeriod(tx, sub, p[0], now);
        n++;
      }
      return n;
    });
  }
  return periods;
}

/** Résiliation immédiate : facture l'usage restant (et le forfait si facturé à terme échu). */
export async function cancelSubscription(db: Db, orgId: string, externalId: string, now = new Date()) {
  return withTx(db, async (tx) => {
    const { rows } = await tx.query(`SELECT * FROM subscriptions WHERE org_id=$1 AND external_id=$2 FOR UPDATE`, [orgId, externalId]);
    const sub = rows[0];
    if (!sub) throw new HttpError(404, `Abonnement introuvable : ${externalId}`, 'not_found');
    if (sub.status === 'canceled') return sub;
    const { rows: p } = await tx.query('SELECT * FROM plans WHERE id=$1', [sub.plan_id]);
    const plan = p[0];
    const ps = new Date(sub.current_period_start);
    const inTrial = sub.trial_ends_at && now.getTime() < new Date(sub.trial_ends_at).getTime();
    const lines: InvoiceLineInput[] = [];
    if (!plan.pay_in_advance && !inTrial) lines.push(fixedLine(plan, ps, now));
    lines.push(...(await usageLines(tx, sub, ps, now)));
    await createInvoice(tx, {
      orgId,
      customerId: sub.customer_id,
      subscriptionId: sub.id,
      periodStart: ps,
      periodEnd: now,
      lines,
      now,
    });
    const { rows: out } = await tx.query(
      `UPDATE subscriptions SET status='canceled', canceled_at=$2 WHERE id=$1 RETURNING *`,
      [sub.id, now],
    );
    await enqueueWebhook(tx, orgId, 'subscription.canceled', { subscription: out[0] });
    return out[0];
  });
}

/** Facture ponctuelle (hors abonnement). */
export async function createOneOffInvoice(
  db: Db,
  orgId: string,
  customerExternalId: string,
  items: { description: string; quantity: number; unit_amount: number }[],
  now = new Date(),
) {
  return withTx(db, async (tx) => {
    const { rows: c } = await tx.query('SELECT id FROM customers WHERE org_id=$1 AND external_id=$2', [orgId, customerExternalId]);
    if (!c[0]) throw new HttpError(404, `Client introuvable : ${customerExternalId}`, 'customer_not_found');
    const inv = await createInvoice(tx, {
      orgId,
      customerId: c[0].id,
      subscriptionId: null,
      periodStart: null,
      periodEnd: null,
      lines: items.map((i) => ({
        kind: 'one_off' as const,
        description: i.description,
        quantity: i.quantity,
        amount: Math.round(i.quantity * i.unit_amount),
      })),
      now,
    });
    if (!inv) throw new HttpError(422, 'Le total de la facture doit être supérieur à 0', 'empty_invoice');
    return inv;
  });
}

/** Estimation de la facture en cours (usage à date), sans rien créer. */
export async function currentUsage(db: Db, orgId: string, externalId: string, now = new Date()) {
  const { rows } = await db.query('SELECT * FROM subscriptions WHERE org_id=$1 AND external_id=$2', [orgId, externalId]);
  if (!rows[0]) throw new HttpError(404, `Abonnement introuvable : ${externalId}`, 'not_found');
  const sub = rows[0];
  const from = new Date(sub.current_period_start);
  const to = now < new Date(sub.current_period_end) ? now : new Date(sub.current_period_end);
  const lines = await usageLines(db, sub, from, to);
  const total = lines.reduce((s, l) => s + l.amount, 0);
  return { from_datetime: from, to_datetime: to, lines, total, total_formatted: fcfa(total) };
}
