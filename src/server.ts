import { buildApp } from './app.js';
import { config } from './config.js';
import { createPool, migrate } from './db.js';
import { startScheduler } from './scheduler.js';

const db = createPool();
const applied = await migrate(db);
const app = await buildApp(db, { logger: true });
if (applied.length) app.log.info({ applied }, 'migrations appliquées');

const stop = config.schedulerEnabled
  ? startScheduler(db, config.schedulerIntervalMs, (msg, data) => app.log.info({ data }, msg))
  : () => {};

await app.listen({ port: config.port, host: '0.0.0.0' });
app.log.info(`Nafa Billing démarré sur ${config.publicUrl}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    stop();
    await app.close();
    await db.end();
    process.exit(0);
  });
}
