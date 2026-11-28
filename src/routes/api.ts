import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import { withTx } from '../db.js';
import { HttpError } from '../util.js';
import { orgByApiKey, publicOrg } from '../services/accounts.js';
import { validateChargeProperties } from '../services/pricing.js';
import { assertWebhookUrl } from '../security.js';
import {
  cancelSubscription,
  createOneOffInvoice,
  createSubscription,
  currentUsage,
  runBilling,
  serializeInvoice,
} from '../services/billing.js';

declare module 'fastify' {
  interface FastifyRequest {
    org: any;
  }
}

const externalId = z.string().trim().min(1).max(120);
const code = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9_\-]+$/i, 'Code : lettres, chiffres, tirets et underscores uniquement');
const amount = z.number().int('Montant en FCFA entiers').nonnegative();
const phone = z
  .string()
  .trim()
  .regex(/^\+\d{8,15}$/, 'Téléphone au format international, ex. +22370000000');

const customerSchema = z.object({
  external_id: externalId,
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().optional().nullable(),
  phone: phone.optional().nullable(),
});

const metricSchema = z.object({
  code,
  name: z.string().trim().min(1).max(120),
  aggregation: z.enum(['count', 'sum', 'max', 'unique_count']),
  field_name: z.string().trim().min(1).max(60).optional().nullable(),
});

const planSchema = z.object({
  code,
  name: z.string().trim().min(1).max(120),
  interval: z.enum(['weekly', 'monthly', 'yearly']),
  amount: amount.default(0),
  pay_in_advance: z.boolean().default(true),
  trial_days: z.number().int().min(0).max(365).default(0),
  charges: z
    .array(
      z.object({
        billable_metric_code: code,
        model: z.enum(['standard', 'package', 'graduated']),
        properties: z.record(z.string(), z.any()),
      }),
    )
    .default([]),
});

const subscriptionSchema = z.object({
  external_customer_id: externalId,
  plan_code: code,
  external_id: externalId,
  started_at: z.coerce.date().optional(),
});

const eventSchema = z.object({
  transaction_id: z.string().trim().min(1).max(120),
  external_subscription_id: externalId,
  code,
  properties: z.record(z.string(), z.any()).default({}),
  timestamp: z.coerce.date().optional(),
});

const oneOffSchema = z.object({
  external_customer_id: externalId,
  items: z
    .array(z.object({ description: z.string().trim().min(1).max(300), quantity: z.number().positive().default(1), unit_amount: amount }))
    .min(1),
});

export async function apiRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.addHook('onRequest', async (req: FastifyRequest) => {
    const h = req.headers.authorization ?? '';
    const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    const org = key ? await orgByApiKey(db, key) : null;
    if (!org) throw new HttpError(401, 'Clé API invalide ou absente (en-tête Authorization: Bearer nafa_sk_…)', 'unauthorized');
    req.org = org;
  });

  app.get('/organization', async (req) => ({ organization: publicOrg(req.org) }));

  app.put('/organization', async (req) => {
    const b = z
      .object({ webhook_url: z.string().url().nullable().optional(), net_payment_days: z.number().int().min(0).max(90).optional() })
      .parse(req.body);
    if (b.webhook_url) assertWebhookUrl(b.webhook_url);
    const { rows } = await db.query(
      `UPDATE organizations
          SET webhook_url = CASE WHEN $2::boolean THEN $3 ELSE webhook_url END,
              net_payment_days = COALESCE($4, net_payment_days)
        WHERE id=$1 RETURNING *`,
      [req.org.id, b.webhook_url !== undefined, b.webhook_url ?? null, b.net_payment_days ?? null],
    );
    return { organization: publicOrg(rows[0]) };
  });

  // ---------- Clients ----------
  app.post('/customers', async (req, reply) => {
    const b = customerSchema.parse(req.body);
    const { rows } = await db.query(
      `INSERT INTO customers (org_id, external_id, name, email, phone) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (org_id, external_id) DO UPDATE SET name=EXCLUDED.name, email=EXCLUDED.email, phone=EXCLUDED.phone
       RETURNING *`,
      [req.org.id, b.external_id, b.name, b.email ?? null, b.phone ?? null],
    );
    reply.code(201);
    return { customer: rows[0] };
  });

  app.get('/customers', async (req) => {
    const { rows } = await db.query('SELECT * FROM customers WHERE org_id=$1 ORDER BY created_at DESC LIMIT 500', [req.org.id]);
    return { customers: rows };
  });

  app.get<{ Params: { id: string } }>('/customers/:id', async (req) => {
    const { rows } = await db.query('SELECT * FROM customers WHERE org_id=$1 AND external_id=$2', [req.org.id, req.params.id]);
    if (!rows[0]) throw new HttpError(404, 'Client introuvable', 'not_found');
    return { customer: rows[0] };
  });

  // ---------- Métriques ----------
  app.post('/billable_metrics', async (req, reply) => {
    const b = metricSchema.parse(req.body);
    if (b.aggregation !== 'count' && !b.field_name)
      throw new HttpError(422, 'field_name est requis pour sum, max et unique_count', 'validation_error');
    const { rows } = await db
      .query(
        `INSERT INTO billable_metrics (org_id, code, name, aggregation, field_name) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [req.org.id, b.code, b.name, b.aggregation, b.field_name ?? null],
      )
      .catch((e) => {
        if (e.code === '23505') throw new HttpError(409, `Métrique déjà existante : ${b.code}`, 'already_exists');
        throw e;
      });
    reply.code(201);
    return { billable_metric: rows[0] };
  });

  app.get('/billable_metrics', async (req) => {
    const { rows } = await db.query('SELECT * FROM billable_metrics WHERE org_id=$1 ORDER BY created_at', [req.org.id]);
    return { billable_metrics: rows };
  });

  // ---------- Plans ----------
  app.post('/plans', async (req, reply) => {
    const b = planSchema.parse(req.body);
    const plan = await withTx(db, async (tx) => {
      const { rows } = await tx
        .query(
          `INSERT INTO plans (org_id, code, name, interval, amount, pay_in_advance, trial_days) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [req.org.id, b.code, b.name, b.interval, b.amount, b.pay_in_advance, b.trial_days],
        )
        .catch((e) => {
          if (e.code === '23505') throw new HttpError(409, `Plan déjà existant : ${b.code}`, 'already_exists');
          throw e;
        });
      const charges = [];
      for (const c of b.charges) {
        const { rows: m } = await tx.query('SELECT id FROM billable_metrics WHERE org_id=$1 AND code=$2', [req.org.id, c.billable_metric_code]);
        if (!m[0]) throw new HttpError(404, `Métrique introuvable : ${c.billable_metric_code}`, 'metric_not_found');
        let props;
        try {
          props = validateChargeProperties(c.model, c.properties);
        } catch (e: any) {
          throw new HttpError(422, `Tarif invalide (${c.billable_metric_code}) : ${e.message}`, 'validation_error');
        }
        const { rows: ch } = await tx.query(
          `INSERT INTO charges (plan_id, billable_metric_id, model, properties) VALUES ($1,$2,$3,$4) RETURNING *`,
          [rows[0].id, m[0].id, c.model, JSON.stringify(props)],
        );
        charges.push({ ...ch[0], billable_metric_code: c.billable_metric_code });
      }
      return { ...rows[0], charges };
    });
    reply.code(201);
    return { plan };
  });

  app.get('/plans', async (req) => {
    const { rows } = await db.query(
      `SELECT p.*, COALESCE(json_agg(json_build_object('model', c.model, 'properties', c.properties, 'billable_metric_code', m.code))
                FILTER (WHERE c.id IS NOT NULL), '[]') AS charges
         FROM plans p LEFT JOIN charges c ON c.plan_id=p.id LEFT JOIN billable_metrics m ON m.id=c.billable_metric_id
        WHERE p.org_id=$1 GROUP BY p.id ORDER BY p.created_at`,
      [req.org.id],
    );
    return { plans: rows };
  });

  // ---------- Abonnements ----------
  app.post('/subscriptions', async (req, reply) => {
    const b = subscriptionSchema.parse(req.body);
    const sub = await createSubscription(db, req.org.id, {
      customerExternalId: b.external_customer_id,
      planCode: b.plan_code,
      externalId: b.external_id,
      startedAt: b.started_at,
    });
    reply.code(201);
    return { subscription: sub };
  });

  app.get('/subscriptions', async (req) => {
    const { rows } = await db.query(
      `SELECT s.*, c.external_id AS external_customer_id, p.code AS plan_code
         FROM subscriptions s JOIN customers c ON c.id=s.customer_id JOIN plans p ON p.id=s.plan_id
        WHERE s.org_id=$1 ORDER BY s.created_at DESC LIMIT 500`,
      [req.org.id],
    );
    return { subscriptions: rows };
  });

  app.delete<{ Params: { id: string } }>('/subscriptions/:id', async (req) => ({
    subscription: await cancelSubscription(db, req.org.id, req.params.id),
  }));

  app.get<{ Params: { id: string } }>('/subscriptions/:id/current_usage', async (req) => ({
    current_usage: await currentUsage(db, req.org.id, req.params.id),
  }));

  // ---------- Événements d'usage ----------
  async function ingest(orgId: string, e: z.infer<typeof eventSchema>) {
    const { rows: s } = await db.query(`SELECT id, status FROM subscriptions WHERE org_id=$1 AND external_id=$2`, [orgId, e.external_subscription_id]);
    if (!s[0]) throw new HttpError(404, `Abonnement introuvable : ${e.external_subscription_id}`, 'subscription_not_found');
    if (s[0].status === 'canceled') throw new HttpError(422, 'Abonnement résilié', 'subscription_canceled');
    const { rows } = await db.query(
      `INSERT INTO events (org_id, transaction_id, subscription_id, code, properties, timestamp)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (org_id, transaction_id) DO NOTHING RETURNING *`,
      [orgId, e.transaction_id, s[0].id, e.code, JSON.stringify(e.properties), e.timestamp ?? new Date()],
    );
    return { event: rows[0] ?? null, duplicate: !rows[0] };
  }

  app.post('/events', async (req, reply) => {
    const out = await ingest(req.org.id, eventSchema.parse(req.body));
    reply.code(out.duplicate ? 200 : 201);
    return out;
  });

  app.post('/events/batch', async (req) => {
    const b = z.object({ events: z.array(eventSchema).min(1).max(500) }).parse(req.body);
    let created = 0;
    let duplicates = 0;
    for (const e of b.events) {
      const r = await ingest(req.org.id, e);
      r.duplicate ? duplicates++ : created++;
    }
    return { created, duplicates };
  });

  // ---------- Factures ----------
  app.get<{ Querystring: { status?: string } }>('/invoices', async (req) => {
    const status = req.query.status && ['finalized', 'paid', 'voided'].includes(req.query.status) ? req.query.status : null;
    const { rows } = await db.query(
      `SELECT * FROM invoices WHERE org_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY issued_at DESC LIMIT 500`,
      [req.org.id, status],
    );
    return { invoices: rows.map(serializeInvoice) };
  });

  app.get<{ Params: { id: string } }>('/invoices/:id', async (req) => {
    const { rows } = await db.query('SELECT * FROM invoices WHERE org_id=$1 AND (id::text=$2 OR number=$2)', [req.org.id, req.params.id]);
    if (!rows[0]) throw new HttpError(404, 'Facture introuvable', 'not_found');
    const { rows: lines } = await db.query('SELECT kind, description, quantity, amount FROM invoice_lines WHERE invoice_id=$1', [rows[0].id]);
    return { invoice: { ...serializeInvoice(rows[0]), lines } };
  });

  app.post('/invoices', async (req, reply) => {
    const b = oneOffSchema.parse(req.body);
    const inv = await createOneOffInvoice(db, req.org.id, b.external_customer_id, b.items);
    reply.code(201);
    return { invoice: serializeInvoice(inv) };
  });

  app.post<{ Params: { id: string } }>('/invoices/:id/void', async (req) => {
    const { rows } = await db.query(
      `UPDATE invoices SET status='voided' WHERE org_id=$1 AND id::text=$2 AND status='finalized' RETURNING *`,
      [req.org.id, req.params.id],
    );
    if (!rows[0]) throw new HttpError(409, 'Seule une facture non payée peut être annulée', 'not_voidable');
    return { invoice: serializeInvoice(rows[0]) };
  });

  // Déclenche manuellement le cycle de facturation du marchand (utile en test)
  app.post('/billing/run', async (req) => ({ periods_billed: await runBilling(db, new Date(), req.org.id) }));
}
