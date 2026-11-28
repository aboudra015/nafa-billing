import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPool, migrate, type Db } from '../src/db.js';
import { runBilling } from '../src/services/billing.js';
import { runDunning } from '../src/services/dunning.js';
import { deliverPendingWebhooks } from '../src/services/webhooks.js';
import { signWaveSandbox } from '../src/providers/wave.js';
import { hmacHex, addDays } from '../src/util.js';
import { tick } from '../src/scheduler.js';

let db: Db;
let app: FastifyInstance;
let apiKey = '';
let cookie = '';
let otherKey = '';

const api = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, key = apiKey) =>
  app.inject({ method, url: `/v1${url}`, headers: { authorization: `Bearer ${key}` }, payload: payload as any });

async function signupOrg(name: string, email: string) {
  const res = await app.inject({ method: 'POST', url: '/signup', payload: { name, email, password: 'motdepasse123' } });
  expect(res.statusCode).toBe(303);
  const { rows } = await db.query('SELECT api_key FROM organizations WHERE email=$1', [email]);
  const sid = res.cookies.find((c) => c.name === 'nafa_sid')!;
  return { key: rows[0].api_key as string, cookie: `nafa_sid=${sid.value}` };
}

const payTokenFromUrl = (url: string) => url.split('/pay/')[1];

beforeAll(async () => {
  db = createPool();
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  app = await buildApp(db);
  const a = await signupOrg('Kanaga Services', 'contact@kanaga.ml');
  apiKey = a.key;
  cookie = a.cookie;
  otherKey = (await signupOrg('Autre Marchand', 'autre@exemple.ml')).key;
});

afterAll(async () => {
  await app?.close();
  await db?.end();
});

describe('Nafa Billing — parcours complet', () => {
  let firstInvoice: any;
  let renewalInvoice: any;

  it('refuse les appels sans clé valide', async () => {
    expect((await api('GET', '/customers', undefined, 'nafa_sk_faux')).statusCode).toBe(401);
  });

  it('crée client, métrique, plan et abonnement (facture d’avance immédiate)', async () => {
    expect((await api('POST', '/customers', { external_id: 'awa', name: 'Boutique Awa', phone: '+22370000001' })).statusCode).toBe(201);
    const bad = await api('POST', '/customers', { external_id: 'x', name: 'X', phone: '70000000' });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().message).toMatch(/international/);

    expect((await api('POST', '/billable_metrics', { code: 'sms', name: 'SMS envoyés', aggregation: 'count' })).statusCode).toBe(201);
    const plan = await api('POST', '/plans', {
      code: 'pro',
      name: 'Pro',
      interval: 'monthly',
      amount: 15000,
      charges: [{ billable_metric_code: 'sms', model: 'standard', properties: { unit_amount: 25, free_units: 100 } }],
    });
    expect(plan.statusCode).toBe(201);
    expect(plan.json().plan.charges).toHaveLength(1);

    const sub = await api('POST', '/subscriptions', { external_customer_id: 'awa', plan_code: 'pro', external_id: 'sub_awa' });
    expect(sub.statusCode).toBe(201);
    const inv = (await api('GET', '/invoices')).json().invoices;
    expect(inv).toHaveLength(1);
    expect(inv[0].total).toBe(15000);
    expect(inv[0].number).toBe('KANA-2026-000001'.replace('2026', String(new Date().getUTCFullYear())));
    firstInvoice = inv[0];

    // message WhatsApp (simulé) avec le lien de paiement
    const { rows } = await db.query('SELECT * FROM notifications ORDER BY created_at');
    expect(rows[0].channel).toBe('whatsapp');
    expect(rows[0].message).toContain(firstInvoice.payment_url);
  });

  it('ingère l’usage de façon idempotente', async () => {
    const events = Array.from({ length: 150 }, (_, i) => ({ transaction_id: `tx_${i}`, external_subscription_id: 'sub_awa', code: 'sms' }));
    expect((await api('POST', '/events/batch', { events })).json()).toEqual({ created: 150, duplicates: 0 });
    const dup = await api('POST', '/events', events[0]);
    expect(dup.statusCode).toBe(200);
    expect(dup.json().duplicate).toBe(true);
    const usage = (await api('GET', '/subscriptions/sub_awa/current_usage')).json().current_usage;
    expect(usage.total).toBe((150 - 100) * 25);
  });

  it('facture le renouvellement (forfait + usage) une seule fois', async () => {
    const future = addDays(new Date(), 32);
    expect(await runBilling(db, future)).toBe(1);
    expect(await runBilling(db, future)).toBe(0); // idempotent
    const invoices = (await api('GET', '/invoices')).json().invoices;
    expect(invoices).toHaveLength(2);
    renewalInvoice = invoices.find((i: any) => i.id !== firstInvoice.id);
    expect(renewalInvoice.total).toBe(15000 + 1250);
    const detail = (await api('GET', `/invoices/${renewalInvoice.id}`)).json().invoice;
    expect(detail.lines.map((l: any) => l.kind).sort()).toEqual(['subscription', 'usage']);
  });

  it('isole les marchands entre eux', async () => {
    expect((await api('GET', '/invoices', undefined, otherKey)).json().invoices).toHaveLength(0);
    expect((await api('GET', `/invoices/${firstInvoice.id}`, undefined, otherKey)).statusCode).toBe(404);
  });

  it('encaisse via Wave (bac à sable signé) et notifie le marchand', async () => {
    await api('PUT', '/organization', { webhook_url: 'https://marchand.test/hooks' });
    const token = payTokenFromUrl(firstInvoice.payment_url);
    const page = await app.inject({ method: 'GET', url: `/pay/${token}` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Payer avec Wave');

    const co = await app.inject({ method: 'POST', url: `/pay/${token}/checkout`, payload: { provider: 'wave' } });
    expect(co.statusCode).toBe(303);
    const sandboxUrl = new URL(co.headers.location as string).pathname;
    expect(sandboxUrl).toMatch(/^\/sandbox\/wave\//);
    const done = await app.inject({ method: 'POST', url: sandboxUrl, payload: { result: 'success' } });
    expect(done.statusCode).toBe(303);

    const inv = (await api('GET', `/invoices/${firstInvoice.id}`)).json().invoice;
    expect(inv.status).toBe('paid');

    // Rejouer le même webhook ne change rien (idempotence)
    const { rows: p } = await db.query(`SELECT provider_ref FROM payments WHERE invoice_id=$1 AND provider='wave'`, [firstInvoice.id]);
    const body = JSON.stringify({ type: 'checkout.session.completed', data: { id: p[0].provider_ref, payment_status: 'succeeded' } });
    const replay = await app.inject({ method: 'POST', url: '/webhooks/wave', headers: { 'content-type': 'application/json', 'wave-signature': signWaveSandbox(body) }, payload: body });
    expect(replay.statusCode).toBe(200);
    expect((await db.query(`SELECT COUNT(*)::int AS n FROM payments WHERE invoice_id=$1 AND status='succeeded'`, [firstInvoice.id])).rows[0].n).toBe(1);

    // Webhooks sortants signés
    const sent: { body: string; sig: string }[] = [];
    const fakeFetch = (async (_url: string, init: any) => {
      sent.push({ body: init.body, sig: init.headers['x-nafa-signature'] });
      return new Response('ok', { status: 200 });
    }) as any;
    expect(await deliverPendingWebhooks(db, fakeFetch)).toBeGreaterThan(0);
    const types = sent.map((s) => JSON.parse(s.body).type);
    expect(types).toEqual(expect.arrayContaining(['invoice.paid', 'payment.succeeded']));
    const { rows: o } = await db.query(`SELECT webhook_secret FROM organizations WHERE api_key=$1`, [apiKey]);
    const [t, v1] = sent[0].sig.split(',').map((kv) => kv.split('=')[1]);
    expect(v1).toBe(hmacHex(o[0].webhook_secret, `${t}.${sent[0].body}`));
  });

  it('rejette un webhook Wave mal signé', async () => {
    const body = JSON.stringify({ type: 'checkout.session.completed', data: { id: 'x' } });
    const res = await app.inject({ method: 'POST', url: '/webhooks/wave', headers: { 'content-type': 'application/json', 'wave-signature': 't=1,v1=abc' }, payload: body });
    expect(res.statusCode).toBe(401);
  });

  it('gère un échec Orange Money puis une nouvelle tentative réussie', async () => {
    const token = payTokenFromUrl(renewalInvoice.payment_url);
    const run = async (result: string) => {
      const co = await app.inject({ method: 'POST', url: `/pay/${token}/checkout`, payload: { provider: 'orange_money' } });
      const path = new URL(co.headers.location as string).pathname;
      expect(path).toMatch(/^\/sandbox\/orange-money\//);
      return app.inject({ method: 'POST', url: path, payload: { result } });
    };
    await run('failed');
    expect((await api('GET', `/invoices/${renewalInvoice.id}`)).json().invoice.status).toBe('finalized');
    await run('success');
    expect((await api('GET', `/invoices/${renewalInvoice.id}`)).json().invoice.status).toBe('paid');

    // Notification Orange Money sans le bon jeton → refusée
    const { rows } = await db.query(`SELECT id FROM payments WHERE provider='orange_money' LIMIT 1`);
    const forged = await app.inject({ method: 'POST', url: `/webhooks/orange-money/${rows[0].id}`, payload: { status: 'SUCCESS', notif_token: 'faux' } });
    expect(forged.statusCode).toBe(401);
    // Une facture payée ne peut plus être réglée
    const again = await app.inject({ method: 'POST', url: `/pay/${token}/checkout`, payload: { provider: 'wave' } });
    expect(again.headers.location).toContain('erreur=');
  });

  it('relance les impayés puis passe l’abonnement en impayé', async () => {
    await api('POST', '/plans', { code: 'echu', name: 'À terme échu', interval: 'monthly', amount: 10000, pay_in_advance: false });
    await api('POST', '/customers', { external_id: 'moussa', name: 'Moussa', phone: '+22376000000' });
    const start = addDays(new Date(), -31);
    await api('POST', '/subscriptions', { external_customer_id: 'moussa', plan_code: 'echu', external_id: 'sub_moussa', started_at: start.toISOString() });
    expect((await api('GET', '/invoices')).json().invoices).toHaveLength(2); // rien d'avance
    const now = new Date();
    await runBilling(db, now);
    const inv = (await api('GET', '/invoices?status=finalized')).json().invoices[0];
    expect(inv.total).toBe(10000);

    const due = new Date(inv.due_date);
    expect(await runDunning(db, addDays(due, 0.5))).toBe(0); // pas encore J+1
    expect(await runDunning(db, addDays(due, 1.1))).toBe(1);
    expect(await runDunning(db, addDays(due, 1.2))).toBe(0); // pas de doublon
    expect(await runDunning(db, addDays(due, 3.1))).toBe(1);
    expect(await runDunning(db, addDays(due, 7.1))).toBe(1);
    const sub = (await api('GET', '/subscriptions')).json().subscriptions.find((s: any) => s.external_id === 'sub_moussa');
    expect(sub.status).toBe('past_due');

    // paiement en espèces depuis le tableau de bord → abonnement réactivé
    const cash = await app.inject({ method: 'POST', url: `/dashboard/invoices/${inv.id}/cash`, headers: { cookie } });
    expect(cash.headers.location).toContain('ok=');
    const sub2 = (await api('GET', '/subscriptions')).json().subscriptions.find((s: any) => s.external_id === 'sub_moussa');
    expect(sub2.status).toBe('active');
  });

  it('résilie avec facture finale à terme échu', async () => {
    await api('POST', '/billable_metrics', { code: 'go', name: 'Données (Go)', aggregation: 'sum', field_name: 'go' });
    await api('POST', '/plans', {
      code: 'data', name: 'Data', interval: 'monthly', amount: 0, pay_in_advance: false,
      charges: [{ billable_metric_code: 'go', model: 'package', properties: { amount: 2000, package_size: 10 } }],
    });
    const created = (await api('POST', '/subscriptions', { external_customer_id: 'awa', plan_code: 'data', external_id: 'sub_data' })).json().subscription;
    await api('POST', '/events', { transaction_id: 'go1', external_subscription_id: 'sub_data', code: 'go', properties: { go: 12.5 } });
    const res = await api('DELETE', '/subscriptions/sub_data');
    expect(res.json().subscription.status).toBe('canceled');
    const last = (await api('GET', '/invoices')).json().invoices.find((i: any) => i.subscription_id === created.id);
    expect(last.total).toBe(4000); // 12,5 Go → 2 paquets de 10 Go
    expect((await api('POST', '/events', { transaction_id: 'go2', external_subscription_id: 'sub_data', code: 'go', properties: { go: 1 } })).statusCode).toBe(422);
  });

  it('facture ponctuelle et annulation', async () => {
    const r = await api('POST', '/invoices', { external_customer_id: 'awa', items: [{ description: 'Installation', quantity: 2, unit_amount: 35000 }] });
    expect(r.statusCode).toBe(201);
    expect(r.json().invoice.total).toBe(70000);
    const v = await api('POST', `/invoices/${r.json().invoice.id}/void`);
    expect(v.json().invoice.status).toBe('voided');
  });

  it('affiche le tableau de bord marchand', async () => {
    for (const url of ['/dashboard', '/dashboard/customers', '/dashboard/plans', '/dashboard/subscriptions', '/dashboard/invoices', '/dashboard/messages', '/dashboard/settings', `/dashboard/invoices/${firstInvoice.id}`]) {
      const res = await app.inject({ method: 'GET', url, headers: { cookie } });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('Nafa');
    }
    expect((await app.inject({ method: 'GET', url: '/dashboard' })).statusCode).toBe(303);
    const created = await app.inject({ method: 'POST', url: '/dashboard/customers', headers: { cookie }, payload: { name: '<script>x</script>', phone: '+22370000009' } });
    expect(created.headers.location).toContain('ok=');
    const list = await app.inject({ method: 'GET', url: '/dashboard/customers', headers: { cookie } });
    expect(list.body).not.toContain('<script>x</script>');
    expect(list.body).toContain('&lt;script&gt;');
  });

  it('le planificateur tourne sans erreur', async () => {
    const r = await tick(db);
    expect(r).not.toBeNull();
    expect((await app.inject({ method: 'GET', url: '/health' })).json().status).toBe('ok');
  });
});
