import type { Queryable } from '../db.js';
import { config } from '../config.js';
import { fcfa, frDate } from '../util.js';

export interface Message {
  orgId: string;
  customerId: string | null;
  invoiceId: string | null;
  recipient: { phone?: string | null; email?: string | null };
  text: string;
}

/**
 * Envoi des messages aux clients finaux.
 * Mode "log" (par défaut) : le message est enregistré en base sans être envoyé.
 * Brancher ici un fournisseur WhatsApp Business / SMS (ex. Twilio, Orange SMS API) pour la production.
 */
export async function notify(q: Queryable, m: Message): Promise<void> {
  const channel = m.recipient.phone ? 'whatsapp' : m.recipient.email ? 'email' : null;
  if (!channel) return;
  const recipient = (m.recipient.phone ?? m.recipient.email)!;
  const status = config.notifier.mode === 'log' ? 'logged' : 'queued';
  await q.query(
    `INSERT INTO notifications (org_id, customer_id, invoice_id, channel, recipient, message, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [m.orgId, m.customerId, m.invoiceId, channel, recipient, m.text, status],
  );
}

export function payLink(payToken: string) {
  return `${config.publicUrl}/pay/${payToken}`;
}

export const templates = {
  invoiceIssued: (orgName: string, customerName: string, number: string, total: number, due: Date, link: string) =>
    `Bonjour ${customerName}, ${orgName} vous a envoyé la facture ${number} de ${fcfa(total)}, à régler avant le ${frDate(due)}. ` +
    `Payez en 1 clic par Wave ou Orange Money : ${link}`,
  reminder: (orgName: string, customerName: string, number: string, total: number, daysLate: number, link: string) =>
    `Rappel ${orgName} : ${customerName}, la facture ${number} de ${fcfa(total)} est en retard de ${daysLate} jour(s). ` +
    `Réglez-la ici : ${link}`,
  receipt: (orgName: string, customerName: string, number: string, total: number) =>
    `Merci ${customerName} ! ${orgName} a bien reçu votre paiement de ${fcfa(total)} pour la facture ${number}.`,
};
