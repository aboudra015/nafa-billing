import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import { config, providerEnabled } from '../config.js';
import { fcfa, frDate, HttpError, safeEqual } from '../util.js';
import { rateLimit, signMessage, verifiedMessage } from '../security.js';
import { html, page } from '../views/html.js';
import { confirmPayment, startCheckout } from '../services/payments.js';
import { parseWaveEvent, signWaveSandbox, verifyWaveSignature } from '../providers/wave.js';

export async function publicRoutes(app: FastifyInstance, { db }: { db: Db }) {
  // ---------- Page de paiement publique ----------
  app.get<{ Params: { token: string }; Querystring: { retour?: string; erreur?: string; s?: string } }>('/pay/:token', async (req, reply) => {
    const { rows } = await db.query(
      `SELECT i.*, o.name AS org_name, c.name AS customer_name FROM invoices i
         JOIN organizations o ON o.id=i.org_id JOIN customers c ON c.id=i.customer_id WHERE i.pay_token=$1`,
      [req.params.token],
    );
    const inv = rows[0];
    if (!inv) return reply.code(404).type('text/html').send(page('Facture introuvable', html`<div class="pay card"><h1>Facture introuvable</h1><p class="mut">Ce lien de paiement n’existe pas ou a expiré.</p></div>`));
    const { rows: lines } = await db.query('SELECT description, amount FROM invoice_lines WHERE invoice_id=$1', [inv.id]);
    const late = inv.status === 'finalized' && new Date(inv.due_date) < new Date();
    // Message d'erreur affiché seulement s'il a été émis par le serveur (signé) : pas de texte arbitraire via l'URL
    const erreur = verifiedMessage(req.query.erreur, req.query.s);
    const notice =
      erreur
        ? html`<div class="flash err">${erreur}</div>`
        : req.query.retour === 'annule'
          ? html`<div class="flash err">Paiement annulé. Vous pouvez réessayer.</div>`
          : req.query.retour === 'succes' && inv.status !== 'paid'
            ? html`<div class="flash">Paiement en cours de confirmation par l’opérateur… Actualisez dans quelques secondes.</div>`
            : '';
    const body = html`<div class="pay">
      <div class="card">
        <div class="mut">${inv.org_name}</div>
        <h1 style="margin:4px 0 0">Facture ${inv.number}</h1>
        <div class="mut">Pour ${inv.customer_name} · émise le ${frDate(inv.issued_at)}</div>
        <div class="amount">${fcfa(inv.total)}</div>
        ${inv.status === 'paid'
          ? html`<div class="flash">✓ Payée le ${frDate(inv.paid_at)}. Merci !</div>`
          : inv.status === 'voided'
            ? html`<div class="flash err">Cette facture a été annulée.</div>`
            : html`<div class="${late ? 'tag late' : 'tag finalized'}">${late ? `En retard · échéance du ${frDate(inv.due_date)}` : `À payer avant le ${frDate(inv.due_date)}`}</div>`}
        <table style="margin-top:14px">${lines.map((l: any) => html`<tr><td>${l.description}</td><td class="n">${fcfa(l.amount)}</td></tr>`)}
          <tr><th>Total</th><th class="n">${fcfa(inv.total)}</th></tr></table>
        ${notice}
        ${inv.status === 'finalized'
          ? html`${providerEnabled('wave') ? html`<form method="post" action="/pay/${inv.pay_token}/checkout"><input type="hidden" name="provider" value="wave"><button class="paybtn wave">Payer avec Wave</button></form>` : ''}
             ${providerEnabled('orange_money') ? html`<form method="post" action="/pay/${inv.pay_token}/checkout"><input type="hidden" name="provider" value="orange_money"><button class="paybtn om">Payer avec Orange Money</button></form>` : ''}`
          : ''}
      </div>
      <p class="mut" style="text-align:center;font-size:13px">Paiement sécurisé · propulsé par <b>Nafa Billing</b></p>
    </div>`;
    return reply.type('text/html').send(page(`Facture ${inv.number}`, body));
  });

  app.post<{ Params: { token: string }; Body: { provider?: string } }>('/pay/:token/checkout', async (req, reply) => {
    const back = (msg: string) =>
      reply.redirect(`/pay/${encodeURIComponent(req.params.token)}?erreur=${encodeURIComponent(msg)}&s=${signMessage(msg)}`, 303);
    // Limite les sessions de paiement créées (anti-abus chez l'opérateur)
    if (!rateLimit(`checkout:${req.ip}`, 30, 10 * 60_000) || !rateLimit(`checkout-inv:${req.params.token}`, 20, 10 * 60_000))
      return back('Trop de tentatives de paiement. Réessayez dans quelques minutes.');
    try {
      const { checkoutUrl } = await startCheckout(db, req.params.token, req.body?.provider ?? '');
      return reply.redirect(checkoutUrl, 303);
    } catch (e: any) {
      if (e instanceof HttpError && e.status !== 404) return back(e.message);
      throw e;
    }
  });

  // ---------- Callbacks opérateurs ----------
  app.post('/webhooks/wave', async (req, reply) => {
    const rawBody = (req as any).rawBody ?? JSON.stringify(req.body ?? {});
    if (!verifyWaveSignature(req.headers['wave-signature'] as string | undefined, rawBody))
      throw new HttpError(401, 'Signature Wave invalide', 'bad_signature');
    const parsed = parseWaveEvent(req.body);
    if (parsed) await confirmPayment(db, { provider: 'wave', providerRef: parsed.providerRef }, parsed.status, req.body, new Date(), parsed).catch((e) => {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
      req.log.warn({ ref: parsed.providerRef }, 'Paiement Wave inconnu');
    });
    return reply.send({ received: true });
  });

  app.post<{ Params: { paymentId: string }; Body: { notif_token?: string; status?: string } }>('/webhooks/orange-money/:paymentId', async (req, reply) => {
    const { rows } = await db.query(`SELECT * FROM payments WHERE id::text=$1 AND provider='orange_money'`, [req.params.paymentId]);
    const p = rows[0];
    const expected = p?.raw?.notif_token;
    const given = req.body?.notif_token;
    if (!p || typeof expected !== 'string' || !expected || typeof given !== 'string' || !safeEqual(given, expected)) throw new HttpError(401, 'Notification Orange Money non authentifiée', 'bad_signature');
    const s = String(req.body?.status ?? '').toUpperCase();
    if (s === 'SUCCESS') await confirmPayment(db, { provider: 'orange_money', paymentId: p.id }, 'succeeded', req.body);
    else if (s === 'FAILED' || s === 'EXPIRED') await confirmPayment(db, { provider: 'orange_money', paymentId: p.id }, 'failed', req.body);
    return reply.send({ received: true });
  });

  // ---------- Simulateurs (mode bac à sable uniquement) ----------
  const simPage = (title: string, color: string, amount: number, number: string, action: string) =>
    page(
      title,
      html`<div class="pay"><div class="card" style="border-top:6px solid ${color}">
        <div class="tag pending">Bac à sable — aucun argent réel</div>
        <h1 style="margin-top:12px">${title}</h1>
        <p>Facture <b>${number}</b></p><div class="amount">${fcfa(amount)}</div>
        <p class="mut">Simulez la réponse de l’opérateur :</p>
        <form method="post" action="${action}"><input type="hidden" name="result" value="success"><button class="paybtn" style="background:${color}">✓ Confirmer le paiement</button></form>
        <form method="post" action="${action}"><input type="hidden" name="result" value="failed"><button class="paybtn" style="background:#667085">✗ Refuser</button></form>
      </div></div>`,
    );

  async function sandboxPayment(where: string, value: string, provider: string) {
    const { rows } = await db.query(
      `SELECT p.*, i.number, i.pay_token FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE p.${where}::text=$1 AND p.provider=$2`,
      [value, provider],
    );
    if (!rows[0]) throw new HttpError(404, 'Session de paiement introuvable', 'not_found');
    return rows[0];
  }

  if (config.wave.mode === 'sandbox' && providerEnabled('wave')) {
    app.get<{ Params: { ref: string } }>('/sandbox/wave/:ref', async (req, reply) => {
      const p = await sandboxPayment('provider_ref', req.params.ref, 'wave');
      return reply.type('text/html').send(simPage('Wave (simulateur)', '#1aa5e6', p.amount, p.number, `/sandbox/wave/${p.provider_ref}`));
    });
    app.post<{ Params: { ref: string }; Body: { result?: string } }>('/sandbox/wave/:ref', async (req, reply) => {
      const p = await sandboxPayment('provider_ref', req.params.ref, 'wave');
      const ok = req.body?.result === 'success';
      // Rejoue exactement le chemin d'un vrai webhook Wave signé
      const evt = {
        id: `EV_sbx_${Date.now()}`,
        type: ok ? 'checkout.session.completed' : 'checkout.session.payment_failed',
        data: { id: p.provider_ref, amount: String(p.amount), currency: 'XOF', client_reference: p.id, payment_status: ok ? 'succeeded' : 'failed' },
      };
      const body = JSON.stringify(evt);
      const res = await app.inject({ method: 'POST', url: '/webhooks/wave', headers: { 'content-type': 'application/json', 'wave-signature': signWaveSandbox(body) }, payload: body });
      if (res.statusCode >= 400) throw new HttpError(500, `Webhook simulé refusé : ${res.body}`);
      return reply.redirect(`/pay/${p.pay_token}?retour=${ok ? 'succes' : 'annule'}`, 303);
    });
  }

  if (config.orangeMoney.mode === 'sandbox' && providerEnabled('orange_money')) {
    app.get<{ Params: { id: string } }>('/sandbox/orange-money/:id', async (req, reply) => {
      const p = await sandboxPayment('id', req.params.id, 'orange_money');
      return reply.type('text/html').send(simPage('Orange Money (simulateur)', '#ff7900', p.amount, p.number, `/sandbox/orange-money/${p.id}`));
    });
    app.post<{ Params: { id: string }; Body: { result?: string } }>('/sandbox/orange-money/:id', async (req, reply) => {
      const p = await sandboxPayment('id', req.params.id, 'orange_money');
      const ok = req.body?.result === 'success';
      const res = await app.inject({
        method: 'POST',
        url: `/webhooks/orange-money/${p.id}`,
        payload: { status: ok ? 'SUCCESS' : 'FAILED', notif_token: p.raw?.notif_token, txnid: `MP${Date.now()}` },
      });
      if (res.statusCode >= 400) throw new HttpError(500, `Notification simulée refusée : ${res.body}`);
      return reply.redirect(`/pay/${p.pay_token}?retour=${ok ? 'succes' : 'annule'}`, 303);
    });
  }
}
