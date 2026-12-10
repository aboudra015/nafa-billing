import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db.js';

// Base factice : ces pages publiques ne lisent que la facture et ses lignes.
const invoice = {
  id: 1, number: 'F-2026-0001', org_name: 'Kanaga Services', customer_name: 'Awa Traoré', total: 25000,
  status: 'finalized', issued_at: new Date(), due_date: new Date(Date.now() + 864e5), pay_token: 'jeton',
};
const fakeDb = {
  query: async (sql: string) => {
    if (sql.includes('FROM invoices i')) return { rows: [invoice] };
    if (sql.includes('FROM invoice_lines')) return { rows: [{ description: 'Abonnement', amount: 25000 }] };
    return { rows: [] };
  },
} as unknown as Db;

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp(fakeDb);
});
afterAll(async () => {
  await app.close();
});

const scriptCloses = (html: string) => html.split('</script>').length - 1;

describe('micro-interactions des pages publiques', () => {
  it('connexion et inscription chargent le kit une seule fois, avec le curseur', async () => {
    for (const url of ['/login', '/signup']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('initUIMotion({"cursor":true');
      expect(res.body).toContain('data-um-reveal');
      expect(scriptCloses(res.body)).toBe(1);
    }
  });

  it('la page de paiement reste sobre : pas de curseur personnalisé', async () => {
    const res = await app.inject({ method: 'GET', url: '/pay/jeton' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('initUIMotion({"cursor":false');
    expect(res.body).toContain('class="paybtn wave" data-um-hover');
    expect(scriptCloses(res.body)).toBe(1);
  });
});
