/**
 * Données de démonstration : compte demo@nafa.ml / demo12345
 * Usage : npm run seed   (après build)  ou  npx tsx src/seed.ts
 */
import { createPool, migrate } from './db.js';
import { signup } from './services/accounts.js';
import { createOneOffInvoice, createSubscription } from './services/billing.js';
import { recordManualPayment } from './services/payments.js';

const db = createPool();
await migrate(db);
const existing = await db.query(`SELECT id FROM organizations WHERE email='demo@nafa.ml'`);
if (existing.rows[0]) {
  console.log('Compte de démo déjà présent : demo@nafa.ml / demo12345');
  await db.end();
  process.exit(0);
}
const org = await signup(db, { name: 'Sahel Connect', email: 'demo@nafa.ml', password: 'demo12345' });
const o = org.id;

const customers = [
  ['awa', 'Boutique Awa Traoré', '+22370112233'],
  ['kone', 'Pharmacie Koné', '+22376445566'],
  ['diallo', 'École Les Étoiles', '+22365778899'],
  ['sissoko', 'Garage Sissoko', '+22379001122'],
];
for (const [ext, name, phone] of customers)
  await db.query('INSERT INTO customers (org_id, external_id, name, phone) VALUES ($1,$2,$3,$4)', [o, ext, name, phone]);

const { rows: m } = await db.query(
  `INSERT INTO billable_metrics (org_id, code, name, aggregation) VALUES ($1,'sms','SMS envoyés','count') RETURNING id`,
  [o],
);
const { rows: p1 } = await db.query(
  `INSERT INTO plans (org_id, code, name, interval, amount) VALUES ($1,'essentiel','Essentiel','monthly',15000) RETURNING id`,
  [o],
);
await db.query(
  `INSERT INTO plans (org_id, code, name, interval, amount, trial_days) VALUES ($1,'pro','Pro','monthly',35000,14)`,
  [o],
);
await db.query(`INSERT INTO charges (plan_id, billable_metric_id, model, properties) VALUES ($1,$2,'standard',$3)`, [
  p1[0].id,
  m[0].id,
  JSON.stringify({ unit_amount: 20, free_units: 200 }),
]);

const ago = (d: number) => new Date(Date.now() - d * 86_400_000);
await createSubscription(db, o, { customerExternalId: 'awa', planCode: 'essentiel', externalId: 'sub_awa' }, ago(3));
await createSubscription(db, o, { customerExternalId: 'kone', planCode: 'essentiel', externalId: 'sub_kone' }, ago(12));
await createSubscription(db, o, { customerExternalId: 'diallo', planCode: 'pro', externalId: 'sub_diallo' }, ago(2));
const paid = await createOneOffInvoice(db, o, 'sissoko', [{ description: 'Installation caisse + formation', quantity: 1, unit_amount: 125000 }], ago(5));
await recordManualPayment(db, o, paid.id);
await createOneOffInvoice(db, o, 'diallo', [{ description: 'Paramétrage du logiciel scolaire', quantity: 1, unit_amount: 60000 }], ago(1));
const { rows: subs } = await db.query(`SELECT id FROM subscriptions WHERE external_id='sub_awa' AND org_id=$1`, [o]);
for (let i = 0; i < 260; i++)
  await db.query(`INSERT INTO events (org_id, transaction_id, subscription_id, code) VALUES ($1,$2,$3,'sms')`, [o, `demo_${i}`, subs[0].id]);

console.log('Données de démo créées. Connexion : demo@nafa.ml / demo12345');
await db.end();
