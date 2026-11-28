import type { Db } from './db.js';
import { runBilling } from './services/billing.js';
import { runDunning } from './services/dunning.js';
import { deliverPendingWebhooks } from './services/webhooks.js';

const LOCK_ID = 727_001; // verrou consultatif : une seule instance exécute les tâches à la fois

export async function tick(db: Db, now = new Date()) {
  const client = await db.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_ID]);
    if (!rows[0].ok) return null;
    try {
      const billed = await runBilling(db, now);
      const reminders = await runDunning(db, now);
      const webhooks = await deliverPendingWebhooks(db);
      return { billed, reminders, webhooks };
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
    }
  } finally {
    client.release();
  }
}

export function startScheduler(db: Db, intervalMs: number, log: (msg: string, data?: unknown) => void) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const r = await tick(db);
      if (r && (r.billed || r.reminders || r.webhooks)) log('planificateur', r);
    } catch (e) {
      log('erreur planificateur', e);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(run, intervalMs);
  setTimeout(run, 2_000);
  return () => clearInterval(timer);
}
