import type { Db } from '../db.js';
import { withTx } from '../db.js';
import { config } from '../config.js';
import { notify, payLink, templates } from './notifier.js';
import { enqueueWebhook } from './webhooks.js';

/**
 * Relances automatiques des factures impayées : un message à J+1, J+3, J+7 après l'échéance
 * (configurable via DUNNING_DAYS). Après la dernière relance, l'abonnement passe en "past_due".
 */
export async function runDunning(db: Db, now = new Date()): Promise<number> {
  const steps = [...config.dunningDays].sort((a, b) => a - b);
  if (steps.length === 0) return 0;
  const { rows } = await db.query(
    `SELECT id FROM invoices WHERE status='finalized' AND due_date < $1 AND reminder_count < $2`,
    [now, steps.length],
  );
  let sent = 0;
  for (const { id } of rows) {
    sent += await withTx(db, async (tx) => {
      const { rows: r } = await tx.query(
        `SELECT i.*, c.name AS customer_name, c.phone, c.email, o.name AS org_name
           FROM invoices i JOIN customers c ON c.id=i.customer_id JOIN organizations o ON o.id=i.org_id
          WHERE i.id=$1 AND i.status='finalized' FOR UPDATE OF i SKIP LOCKED`,
        [id],
      );
      const inv = r[0];
      if (!inv) return 0;
      const daysLate = Math.floor((now.getTime() - new Date(inv.due_date).getTime()) / 86_400_000);
      const step = steps[inv.reminder_count];
      if (step === undefined || daysLate < step) return 0;

      await notify(tx, {
        orgId: inv.org_id,
        customerId: inv.customer_id,
        invoiceId: inv.id,
        recipient: { phone: inv.phone, email: inv.email },
        text: templates.reminder(inv.org_name, inv.customer_name, inv.number, inv.total, daysLate, payLink(inv.pay_token)),
      });
      const count = inv.reminder_count + 1;
      await tx.query(`UPDATE invoices SET reminder_count=$2, last_reminder_at=$3 WHERE id=$1`, [inv.id, count, now]);
      if (count >= steps.length && inv.subscription_id) {
        const { rows: s } = await tx.query(
          `UPDATE subscriptions SET status='past_due' WHERE id=$1 AND status='active' RETURNING *`,
          [inv.subscription_id],
        );
        if (s[0]) await enqueueWebhook(tx, inv.org_id, 'subscription.past_due', { subscription: s[0], invoice_id: inv.id });
      }
      return 1;
    });
  }
  return sent;
}

/** Relance manuelle depuis le tableau de bord. */
export async function sendManualReminder(db: Db, orgId: string, invoiceId: string, now = new Date()) {
  const { rows } = await db.query(
    `SELECT i.*, c.name AS customer_name, c.phone, c.email, o.name AS org_name
       FROM invoices i JOIN customers c ON c.id=i.customer_id JOIN organizations o ON o.id=i.org_id
      WHERE i.id=$1 AND i.org_id=$2 AND i.status='finalized'`,
    [invoiceId, orgId],
  );
  const inv = rows[0];
  if (!inv) return false;
  const daysLate = Math.max(0, Math.floor((now.getTime() - new Date(inv.due_date).getTime()) / 86_400_000));
  await notify(db, {
    orgId,
    customerId: inv.customer_id,
    invoiceId: inv.id,
    recipient: { phone: inv.phone, email: inv.email },
    text: templates.reminder(inv.org_name, inv.customer_name, inv.number, inv.total, daysLate, payLink(inv.pay_token)),
  });
  await db.query(`UPDATE invoices SET last_reminder_at=$2 WHERE id=$1`, [inv.id, now]);
  return true;
}
