import type { Db, Tx } from '../db.js';
import { withTx } from '../db.js';
import { config } from '../config.js';
import { getProvider } from '../providers/index.js';
import { HttpError } from '../util.js';
import { enqueueWebhook } from './webhooks.js';
import { notify, templates } from './notifier.js';
import { serializeInvoice } from './billing.js';

/** Lance un paiement mobile money pour une facture (lien public /pay/:token). */
export async function startCheckout(db: Db, payToken: string, providerName: string) {
  const provider = getProvider(providerName);
  if (!provider) throw new HttpError(400, 'Moyen de paiement inconnu', 'bad_provider');
  const { rows } = await db.query('SELECT * FROM invoices WHERE pay_token=$1', [payToken]);
  const invoice = rows[0];
  if (!invoice) throw new HttpError(404, 'Facture introuvable', 'not_found');
  if (invoice.status !== 'finalized') throw new HttpError(409, 'Cette facture n’est plus à payer', 'not_payable');

  const { rows: pr } = await db.query(
    `INSERT INTO payments (org_id, invoice_id, provider, status, amount) VALUES ($1,$2,$3,'pending',$4) RETURNING id`,
    [invoice.org_id, invoice.id, provider.name, invoice.total],
  );
  const paymentId: string = pr[0].id;
  try {
    const out = await provider.createCheckout({
      paymentId,
      amount: invoice.total,
      invoiceNumber: invoice.number,
      successUrl: `${config.publicUrl}/pay/${payToken}?retour=succes`,
      cancelUrl: `${config.publicUrl}/pay/${payToken}?retour=annule`,
      notifyUrl: `${config.publicUrl}/webhooks/orange-money/${paymentId}`,
    });
    await db.query(`UPDATE payments SET provider_ref=$2, checkout_url=$3, raw=$4, updated_at=now() WHERE id=$1`, [
      paymentId,
      out.providerRef,
      out.checkoutUrl,
      JSON.stringify(out.raw),
    ]);
    return { paymentId, checkoutUrl: out.checkoutUrl };
  } catch (e: any) {
    await db.query(`UPDATE payments SET status='failed', raw=$2, updated_at=now() WHERE id=$1`, [
      paymentId,
      JSON.stringify({ error: String(e?.message ?? e) }),
    ]);
    throw new HttpError(502, 'Le service de paiement est indisponible, réessayez dans un instant', 'provider_error');
  }
}

async function markInvoicePaid(tx: Tx, invoiceId: string, now: Date) {
  const { rows } = await tx.query(
    `UPDATE invoices SET status='paid', paid_at=$2 WHERE id=$1 AND status='finalized' RETURNING *`,
    [invoiceId, now],
  );
  const invoice = rows[0];
  if (!invoice) return null; // déjà payée ou annulée
  const { rows: meta } = await tx.query(
    `SELECT o.name AS org_name, c.* FROM customers c JOIN organizations o ON o.id = c.org_id WHERE c.id = $1`,
    [invoice.customer_id],
  );
  await enqueueWebhook(tx, invoice.org_id, 'invoice.paid', { invoice: serializeInvoice(invoice) });
  await notify(tx, {
    orgId: invoice.org_id,
    customerId: invoice.customer_id,
    invoiceId: invoice.id,
    recipient: meta[0],
    text: templates.receipt(meta[0].org_name, meta[0].name, invoice.number, invoice.total),
  });
  // Réactive l'abonnement si plus aucune facture en retard
  if (invoice.subscription_id) {
    await tx.query(
      `UPDATE subscriptions s SET status='active'
        WHERE s.id=$1 AND s.status='past_due'
          AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.subscription_id=s.id AND i.status='finalized' AND i.due_date < $2)`,
      [invoice.subscription_id, now],
    );
  }
  return invoice;
}

/** Confirmation idempotente d'un paiement (callback opérateur ou simulateur). */
export async function confirmPayment(
  db: Db,
  match: { provider: string; providerRef?: string; paymentId?: string },
  status: 'succeeded' | 'failed',
  raw: unknown,
  now = new Date(),
  paid?: { amount?: number; currency?: string },
) {
  return withTx(db, async (tx) => {
    const { rows } = match.paymentId
      ? await tx.query(`SELECT * FROM payments WHERE id=$1 AND provider=$2 FOR UPDATE`, [match.paymentId, match.provider])
      : await tx.query(`SELECT * FROM payments WHERE provider=$1 AND provider_ref=$2 FOR UPDATE`, [match.provider, match.providerRef]);
    const payment = rows[0];
    if (!payment) throw new HttpError(404, 'Paiement introuvable', 'not_found');
    if (payment.status !== 'pending') return { payment, changed: false };
    // Défense en profondeur : un paiement « réussi » d'un montant ou d'une devise inattendus ne solde pas la facture
    if (status === 'succeeded' && paid &&
        ((paid.amount !== undefined && !(paid.amount >= payment.amount)) || (paid.currency !== undefined && paid.currency !== 'XOF')))
      status = 'failed';

    const merged = { ...(payment.raw ?? {}), callback: raw };
    const { rows: up } = await tx.query(
      `UPDATE payments SET status=$2, raw=$3, updated_at=now() WHERE id=$1 RETURNING *`,
      [payment.id, status, JSON.stringify(merged)],
    );
    if (status === 'succeeded') {
      await markInvoicePaid(tx, payment.invoice_id, now);
      await enqueueWebhook(tx, payment.org_id, 'payment.succeeded', { payment: publicPayment(up[0]) });
    } else {
      await enqueueWebhook(tx, payment.org_id, 'payment.failed', { payment: publicPayment(up[0]) });
    }
    return { payment: up[0], changed: true };
  });
}

/** Encaissement hors ligne (espèces, virement) saisi depuis le tableau de bord. */
export async function recordManualPayment(db: Db, orgId: string, invoiceId: string, now = new Date()) {
  return withTx(db, async (tx) => {
    const { rows } = await tx.query(`SELECT * FROM invoices WHERE id=$1 AND org_id=$2 FOR UPDATE`, [invoiceId, orgId]);
    const inv = rows[0];
    if (!inv) throw new HttpError(404, 'Facture introuvable', 'not_found');
    if (inv.status !== 'finalized') throw new HttpError(409, 'Facture déjà réglée ou annulée', 'not_payable');
    const { rows: p } = await tx.query(
      `INSERT INTO payments (org_id, invoice_id, provider, status, amount) VALUES ($1,$2,'cash','succeeded',$3) RETURNING *`,
      [orgId, invoiceId, inv.total],
    );
    await markInvoicePaid(tx, invoiceId, now);
    await enqueueWebhook(tx, orgId, 'payment.succeeded', { payment: publicPayment(p[0]) });
    return p[0];
  });
}

export function publicPayment(p: any) {
  return { id: p.id, invoice_id: p.invoice_id, provider: p.provider, status: p.status, amount: p.amount, created_at: p.created_at };
}
