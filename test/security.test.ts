import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPool, migrate, type Db } from '../src/db.js';
import { signWaveSandbox, verifyWaveSignature } from '../src/providers/wave.js';
import { assertWebhookUrl, isPrivateAddress, resetRateLimits, safeWebhookFetch } from '../src/security.js';
import { hmacHex } from '../src/util.js';

let db: Db;
let app: FastifyInstance;
let apiKey = '';
let cookie = '';

const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url: `/v1${url}`, headers: { authorization: `Bearer ${apiKey}` }, payload: payload as any });

beforeAll(async () => {
  db = createPool();
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  app = await buildApp(db);
  resetRateLimits();
  const res = await app.inject({ method: 'POST', url: '/signup', payload: { name: 'Sécu SARL', email: 'secu@exemple.ml', password: 'motdepasse123' } });
  expect(res.statusCode).toBe(303);
  apiKey = (await db.query('SELECT api_key FROM organizations WHERE email=$1', ['secu@exemple.ml'])).rows[0].api_key;
  cookie = `nafa_sid=${res.cookies.find((c) => c.name === 'nafa_sid')!.value}`;
  await api('POST', '/customers', { external_id: 'c1', name: 'Client', phone: '+22370000001' });
});

afterAll(async () => {
  await app?.close();
  await db?.end();
});

async function newInvoice(amount = 10000) {
  const r = await api('POST', '/invoices', { external_customer_id: 'c1', items: [{ description: 'X', quantity: 1, unit_amount: amount }] });
  return r.json().invoice;
}

describe('Sécurité', () => {
  it('la session ne contient pas l’identifiant du marchand et est révoquée à la déconnexion', async () => {
    const { rows } = await db.query('SELECT id FROM organizations WHERE email=$1', ['secu@exemple.ml']);
    expect(decodeURIComponent(cookie)).not.toContain(rows[0].id);
    const login = await app.inject({ method: 'POST', url: '/login', payload: { email: 'secu@exemple.ml', password: 'motdepasse123' } });
    const c2 = `nafa_sid=${login.cookies.find((c) => c.name === 'nafa_sid')!.value}`;
    expect((await app.inject({ method: 'GET', url: '/dashboard', headers: { cookie: c2 } })).statusCode).toBe(200);
    await app.inject({ method: 'POST', url: '/logout', headers: { cookie: c2 } });
    expect((await app.inject({ method: 'GET', url: '/dashboard', headers: { cookie: c2 } })).statusCode).toBe(303);
  });

  it('refuse les formulaires envoyés depuis un autre site (CSRF)', async () => {
    const a = await app.inject({ method: 'POST', url: '/dashboard/settings/rotate-key', headers: { cookie, origin: 'https://evil.example' } });
    expect(a.statusCode).toBe(403);
    const b = await app.inject({ method: 'POST', url: '/dashboard/settings/rotate-key', headers: { cookie, 'sec-fetch-site': 'cross-site' } });
    expect(b.statusCode).toBe(403);
    const ok = await app.inject({ method: 'POST', url: '/dashboard/customers', headers: { cookie, origin: 'http://nafa.test' }, payload: { name: 'Légitime' } });
    expect(ok.statusCode).toBe(303);
  });

  it('n’affiche pas de message forgé dans l’URL (page de paiement et tableau de bord)', async () => {
    const inv = await newInvoice();
    const token = inv.payment_url.split('/pay/')[1];
    const forged = await app.inject({ method: 'GET', url: `/pay/${token}?erreur=${encodeURIComponent('Payez au +22399999999')}` });
    expect(forged.body).not.toContain('+22399999999');
    const dash = await app.inject({ method: 'GET', url: `/dashboard?err=${encodeURIComponent('Compte suspendu')}`, headers: { cookie } });
    expect(dash.body).not.toContain('Compte suspendu');
    // Un message légitime (signé par le serveur) s'affiche toujours
    const r = await app.inject({ method: 'POST', url: '/dashboard/customers', headers: { cookie }, payload: { name: 'Awa' } });
    const page = await app.inject({ method: 'GET', url: r.headers.location as string, headers: { cookie } });
    expect(page.body).toContain('Client ajouté');
  });

  it('pose les en-têtes de sécurité', async () => {
    const res = await app.inject({ method: 'GET', url: '/dashboard', headers: { cookie } });
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('bloque les webhooks vers des adresses internes (SSRF)', async () => {
    for (const url of ['http://127.0.0.1:5432/', 'http://169.254.169.254/latest/meta-data', 'http://localhost/', 'http://[::1]/', 'http://10.0.0.5/', 'file:///etc/passwd', 'http://u:p@exemple.ml/'])
      expect((await api('PUT', '/organization', { webhook_url: url })).statusCode, url).toBe(422);
    expect((await api('PUT', '/organization', { webhook_url: 'https://hooks.exemple.ml/nafa' })).statusCode).toBe(200);
    expect(() => assertWebhookUrl('http://0x7f000001/')).toThrow(); // 127.0.0.1 en hexadécimal, normalisé par URL
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateAddress('192.168.1.10')).toBe(true);
    expect(isPrivateAddress('41.73.12.4')).toBe(false);
    await expect(safeWebhookFetch('http://127.0.0.1:1/')).rejects.toThrow();
  });

  it('refuse un paiement Wave d’un montant inférieur à la facture', async () => {
    const inv = await newInvoice(50000);
    const token = inv.payment_url.split('/pay/')[1];
    const co = await app.inject({ method: 'POST', url: `/pay/${token}/checkout`, payload: { provider: 'wave' } });
    const ref = new URL(co.headers.location as string).pathname.split('/').pop();
    const body = JSON.stringify({ type: 'checkout.session.completed', data: { id: ref, amount: '100', currency: 'XOF', payment_status: 'succeeded' } });
    const res = await app.inject({ method: 'POST', url: '/webhooks/wave', headers: { 'content-type': 'application/json', 'wave-signature': signWaveSandbox(body) }, payload: body });
    expect(res.statusCode).toBe(200);
    expect((await api('GET', `/invoices/${inv.id}`)).json().invoice.status).toBe('finalized');
  });

  it('valide strictement la signature Wave', () => {
    const body = '{"a":1}';
    expect(verifyWaveSignature(signWaveSandbox(body), body)).toBe(true);
    expect(verifyWaveSignature(signWaveSandbox(body), body + ' ')).toBe(false);
    expect(verifyWaveSignature(`t=abc,v1=${hmacHex('x', 'abc' + body)}`, body)).toBe(false);
    expect(verifyWaveSignature(signWaveSandbox(body, 'secret-connu'), body)).toBe(false); // plus de secret par défaut
  });

  it('limite les tentatives de connexion (force brute)', async () => {
    resetRateLimits();
    let last = '';
    for (let i = 0; i < 11; i++) {
      const r = await app.inject({ method: 'POST', url: '/login', payload: { email: 'secu@exemple.ml', password: `mauvais${i}` } });
      last = decodeURIComponent(r.headers.location as string);
    }
    expect(last).toContain('Trop de tentatives');
    const good = await app.inject({ method: 'POST', url: '/login', payload: { email: 'secu@exemple.ml', password: 'motdepasse123' } });
    expect(decodeURIComponent(good.headers.location as string)).toContain('Trop de tentatives');
    resetRateLimits();
  });
});
