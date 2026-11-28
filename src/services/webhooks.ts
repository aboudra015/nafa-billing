import type { Db, Queryable } from '../db.js';
import { hmacHex, token } from '../util.js';
import { safeWebhookFetch } from '../security.js';

export type WebhookEvent =
  | 'invoice.created'
  | 'invoice.paid'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'subscription.created'
  | 'subscription.canceled'
  | 'subscription.past_due';

/** Met un webhook en file (dans la même transaction que l'action métier). */
export async function enqueueWebhook(q: Queryable, orgId: string, type: WebhookEvent, data: unknown) {
  const { rows } = await q.query<{ webhook_url: string | null }>('SELECT webhook_url FROM organizations WHERE id = $1', [orgId]);
  if (!rows[0]?.webhook_url) return;
  const payload = { id: token('evt_', 12), type, created_at: new Date().toISOString(), data };
  await q.query(
    `INSERT INTO webhook_deliveries (org_id, event_type, payload, status) VALUES ($1, $2, $3, 'pending')`,
    [orgId, type, JSON.stringify(payload)],
  );
}

/** En-tête de signature : t=<timestamp>,v1=<hmac_sha256(secret, `${t}.${body}`)> */
export function signWebhook(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${hmacHex(secret, `${timestamp}.${body}`)}`;
}

const MAX_ATTEMPTS = 8;

export async function deliverPendingWebhooks(db: Db, fetchImpl: typeof fetch = safeWebhookFetch, limit = 50): Promise<number> {
  const { rows } = await db.query(
    `SELECT d.id, d.payload, d.attempts, o.webhook_url, o.webhook_secret
       FROM webhook_deliveries d JOIN organizations o ON o.id = d.org_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= now()
      ORDER BY d.next_attempt_at LIMIT $1`,
    [limit],
  );
  let delivered = 0;
  for (const d of rows) {
    const body = JSON.stringify(d.payload);
    const attempts = d.attempts + 1;
    try {
      if (!d.webhook_url) throw new Error('Aucune URL de webhook configurée');
      const res = await fetchImpl(d.webhook_url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-nafa-signature': signWebhook(d.webhook_secret, body) },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`); // les redirections (3xx) ne sont pas suivies
      await db.query(`UPDATE webhook_deliveries SET status='delivered', attempts=$2, last_error=NULL WHERE id=$1`, [d.id, attempts]);
      delivered++;
    } catch (e: any) {
      const failed = attempts >= MAX_ATTEMPTS;
      // Backoff exponentiel : 2, 4, 8… minutes
      await db.query(
        `UPDATE webhook_deliveries
            SET attempts=$2, last_error=$3, status=$4, next_attempt_at = now() + ($5 || ' minutes')::interval
          WHERE id=$1`,
        [d.id, attempts, String(e?.message ?? e).slice(0, 500), failed ? 'failed' : 'pending', String(2 ** attempts)],
      );
    }
  }
  return delivered;
}
