import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';

import { config } from '../config.js';
import { fcfa, frDate, HttpError } from '../util.js';
import { html, page, type Safe } from '../views/html.js';
import { createSession, destroySession, login, orgBySession, rotateApiKey, signup } from '../services/accounts.js';
import { assertWebhookUrl, rateLimit, signMessage, verifiedMessage } from '../security.js';
import { cancelSubscription, createOneOffInvoice, createSubscription } from '../services/billing.js';
import { recordManualPayment } from '../services/payments.js';
import { sendManualReminder } from '../services/dunning.js';
import { payLink } from '../services/notifier.js';

const COOKIE = 'nafa_sid';
const STATUS_FR: Record<string, string> = {
  finalized: 'À payer', paid: 'Payée', voided: 'Annulée', late: 'En retard',
  active: 'Actif', past_due: 'Impayé', canceled: 'Résilié',
  pending: 'En attente', succeeded: 'Réussi', failed: 'Échoué', delivered: 'Livré', logged: 'Simulé',
};
const INTERVAL_FR: Record<string, string> = { weekly: 'Hebdo', monthly: 'Mensuel', yearly: 'Annuel' };
const PROVIDER_FR: Record<string, string> = { wave: 'Wave', orange_money: 'Orange Money', cash: 'Espèces / hors ligne' };

const tag = (status: string, dueDate?: Date | string) => {
  const s = status === 'finalized' && dueDate && new Date(dueDate) < new Date() ? 'late' : status;
  return html`<span class="tag ${s}">${STATUS_FR[s] ?? s}</span>`;
};

function shell(req: FastifyRequest, active: string, title: string, body: Safe): string {
  const q = req.query as Record<string, string | undefined>;
  const nav = [
    ['/dashboard', 'Tableau de bord'], ['/dashboard/customers', 'Clients'], ['/dashboard/plans', 'Plans'],
    ['/dashboard/subscriptions', 'Abonnements'], ['/dashboard/invoices', 'Factures'], ['/dashboard/messages', 'Messages'],
    ['/dashboard/settings', 'Paramètres'],
  ];
  return page(
    title,
    html`<header class="top"><a class="brand" href="/dashboard">Nafa <b>Billing</b></a>
      <nav>${nav.map(([href, label]) => html`<a href="${href}" class="${href === active ? 'on' : ''}">${label}</a>`)}</nav>
      <span class="sp"></span><span class="mut" style="color:#bfe0d5">${req.org.name}</span>
      <form method="post" action="/logout"><button class="small sec" style="background:transparent;color:#fff;border-color:#7fb8a8">Déconnexion</button></form></header>
      <main>${flash(q.ok, q.s, '')}${flash(q.err, q.s, ' err')}
      <h1>${title}</h1>${body}</main>`,
  );
}

/** Les messages passent par l'URL mais sont signés : impossible d'afficher un texte forgé par un tiers. */
const flash = (msg: unknown, sig: unknown, cls: string) => {
  const m = verifiedMessage(msg, sig);
  return m ? html`<div class="flash${cls}">${m}</div>` : '';
};

const go = (reply: FastifyReply, path: string, kind: 'ok' | 'err', msg: string) =>
  reply.redirect(`${path}${path.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(msg)}&s=${signMessage(msg)}`, 303);

/** Exécute une action de formulaire et redirige avec un message (succès ou erreur lisible). */
async function action(reply: FastifyReply, back: string, ok: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    return go(reply, back, 'ok', ok);
  } catch (e: any) {
    const msg = e instanceof HttpError ? e.message : e?.issues ? e.issues.map((i: any) => i.message).join(' · ') : 'Une erreur est survenue';
    return go(reply, back, 'err', msg);
  }
}

const num = (v: unknown) => (v === undefined || v === '' ? NaN : Number(String(v).replace(/\s/g, '')));

export async function dashboardRoutes(app: FastifyInstance, { db }: { db: Db }) {
  const cookieOpts = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.publicUrl.startsWith('https'), signed: true, maxAge: 60 * 60 * 24 * 14 };

  async function requireOrg(req: FastifyRequest, reply: FastifyReply) {
    const c = req.cookies[COOKIE];
    const un = c ? req.unsignCookie(c) : null;
    if (!un?.valid || !un.value) return reply.redirect('/login', 303);
    const org = await orgBySession(db, un.value);
    if (!org) return reply.redirect('/login', 303);
    req.org = org;
  }

  // ---------- Authentification ----------
  const authPage = (title: string, form: Safe, err?: string) =>
    page(title, html`<div class="auth"><a class="brand" href="/">Nafa <b style="color:var(--gold)">Billing</b></a>
      <p class="mut" style="text-align:center;margin-top:0">Facturez. Encaissez par Wave et Orange Money. Relancez automatiquement.</p>
      <div class="card">${err ? html`<div class="flash err">${err}</div>` : ''}${form}</div></div>`);

  const authError = (reply: FastifyReply, path: string, msg: string) =>
    reply.redirect(`${path}?err=${encodeURIComponent(msg)}&s=${signMessage(msg)}`, 303);

  app.get('/', async (req, reply) => reply.redirect(req.cookies[COOKIE] ? '/dashboard' : '/login', 303));

  app.get<{ Querystring: { err?: string; s?: string } }>('/login', async (req, reply) =>
    reply.type('text/html').send(authPage('Connexion', html`<h1>Connexion</h1><form method="post" action="/login">
      <label>E-mail</label><input name="email" type="email" required autofocus>
      <label style="margin-top:10px">Mot de passe</label><input name="password" type="password" required>
      <p><button style="width:100%">Se connecter</button></p></form><p class="mut">Pas encore de compte ? <a href="/signup">Créer mon espace</a></p>`, verifiedMessage(req.query.err, req.query.s) ?? undefined)));

  app.post<{ Body: { email?: string; password?: string } }>('/login', async (req, reply) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    // Anti force brute : par IP et par compte visé
    if (!rateLimit(`login-ip:${req.ip}`, 30, 15 * 60_000) || !rateLimit(`login-email:${email}`, 10, 15 * 60_000))
      return authError(reply, '/login', 'Trop de tentatives. Réessayez dans 15 minutes.');
    const org = await login(db, email, String(req.body?.password ?? ''));
    if (!org) return authError(reply, '/login', 'E-mail ou mot de passe incorrect');
    reply.setCookie(COOKIE, await createSession(db, org.id), cookieOpts);
    return reply.redirect('/dashboard', 303);
  });

  app.get<{ Querystring: { err?: string; s?: string } }>('/signup', async (req, reply) =>
    reply.type('text/html').send(authPage('Créer un compte', html`<h1>Créer mon espace marchand</h1><form method="post" action="/signup">
      <label>Nom de l’entreprise</label><input name="name" required autofocus>
      <label style="margin-top:10px">E-mail</label><input name="email" type="email" required>
      <label style="margin-top:10px">Mot de passe (8 caractères min.)</label><input name="password" type="password" minlength="8" required>
      <p><button style="width:100%">Créer mon compte</button></p></form><p class="mut">Déjà inscrit ? <a href="/login">Se connecter</a></p>`, verifiedMessage(req.query.err, req.query.s) ?? undefined)));

  app.post<{ Body: { name?: string; email?: string; password?: string } }>('/signup', async (req, reply) => {
    if (!rateLimit(`signup-ip:${req.ip}`, 10, 60 * 60_000)) return authError(reply, '/signup', 'Trop d’inscriptions depuis cette adresse. Réessayez plus tard.');
    try {
      const org = await signup(db, { name: String(req.body?.name ?? ''), email: String(req.body?.email ?? ''), password: String(req.body?.password ?? '') });
      reply.setCookie(COOKIE, await createSession(db, org.id), cookieOpts);
      return go(reply, '/dashboard/settings', 'ok', 'Bienvenue ! Voici votre clé API.');
    } catch (e: any) {
      return authError(reply, '/signup', e instanceof HttpError ? e.message : 'Inscription impossible');
    }
  });

  app.post('/logout', async (req, reply) => {
    const c = req.cookies[COOKIE];
    const un = c ? req.unsignCookie(c) : null;
    if (un?.valid && un.value) await destroySession(db, un.value);
    reply.clearCookie(COOKIE, { path: '/' });
    return reply.redirect('/login', 303);
  });

  // ---------- Espace marchand ----------
  await app.register(async (d) => {
    d.addHook('preHandler', requireOrg);

    d.get('/dashboard', async (req, reply) => {
      const o = req.org.id;
      const { rows: [k] } = await db.query(
        `SELECT
           (SELECT COALESCE(SUM(total),0) FROM invoices WHERE org_id=$1 AND status='paid' AND paid_at >= date_trunc('month', now())) AS collected,
           (SELECT COALESCE(SUM(total),0) FROM invoices WHERE org_id=$1 AND status='finalized') AS outstanding,
           (SELECT COALESCE(SUM(total),0) FROM invoices WHERE org_id=$1 AND status='finalized' AND due_date < now()) AS overdue,
           (SELECT COALESCE(SUM(CASE p.interval WHEN 'weekly' THEN p.amount*52/12.0 WHEN 'yearly' THEN p.amount/12.0 ELSE p.amount END),0)
              FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.org_id=$1 AND s.status<>'canceled') AS mrr,
           (SELECT COUNT(*) FROM subscriptions WHERE org_id=$1 AND status<>'canceled') AS subs`,
        [o],
      );
      const { rows: recent } = await db.query(
        `SELECT i.*, c.name AS customer_name FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.org_id=$1 ORDER BY i.issued_at DESC LIMIT 8`,
        [o],
      );
      const empty = recent.length === 0;
      return reply.type('text/html').send(shell(req, '/dashboard', 'Tableau de bord', html`
        <div class="kpis">
          <div class="kpi"><div class="l">Encaissé ce mois</div><div class="v">${fcfa(k.collected)}</div></div>
          <div class="kpi"><div class="l">Revenu récurrent mensuel</div><div class="v">${fcfa(k.mrr)}</div><div class="mut">${k.subs} abonnement(s) actif(s)</div></div>
          <div class="kpi"><div class="l">Reste à encaisser</div><div class="v">${fcfa(k.outstanding)}</div></div>
          <div class="kpi"><div class="l">Dont en retard</div><div class="v" style="color:${k.overdue > 0 ? 'var(--red)' : 'inherit'}">${fcfa(k.overdue)}</div></div>
        </div>
        ${empty
          ? html`<div class="card"><h2 style="margin-top:0">Bien démarrer en 3 étapes</h2><ol>
              <li><a href="/dashboard/customers">Ajoutez un client</a> avec son numéro WhatsApp.</li>
              <li><a href="/dashboard/plans">Créez un plan</a> (ex. « Mensuel 15 000 FCFA »), ou émettez directement une <a href="/dashboard/invoices">facture ponctuelle</a>.</li>
              <li>Le client reçoit son lien et paie par Wave ou Orange Money ; les relances partent toutes seules.</li></ol></div>`
          : html`<h2>Dernières factures</h2>${invoiceTable(recent)}`}`));
    });

    // ----- Clients -----
    d.get('/dashboard/customers', async (req, reply) => {
      const { rows } = await db.query(
        `SELECT c.*, (SELECT COALESCE(SUM(total),0) FROM invoices i WHERE i.customer_id=c.id AND i.status='finalized') AS due
           FROM customers c WHERE org_id=$1 ORDER BY created_at DESC`,
        [req.org.id],
      );
      return reply.type('text/html').send(shell(req, '/dashboard/customers', 'Clients', html`
        <div class="card"><form class="grid" method="post" action="/dashboard/customers">
          <div><label>Nom</label><input name="name" required></div>
          <div><label>Téléphone WhatsApp</label><input name="phone" placeholder="+22370000000"></div>
          <div><label>E-mail</label><input name="email" type="email"></div>
          <div><label>Référence (optionnel)</label><input name="external_id" placeholder="auto"></div>
          <div><button>Ajouter le client</button></div></form></div>
        <table><tr><th>Client</th><th>Référence</th><th>Contact</th><th class="n">Reste dû</th></tr>
        ${rows.map((c: any) => html`<tr><td>${c.name}</td><td><code>${c.external_id}</code></td><td>${c.phone ?? ''} ${c.email ? html`<span class="mut">${c.email}</span>` : ''}</td><td class="n">${fcfa(c.due)}</td></tr>`)}
        ${rows.length === 0 ? html`<tr><td colspan="4" class="mut">Aucun client pour l’instant.</td></tr>` : ''}</table>`));
    });

    d.post<{ Body: Record<string, string> }>('/dashboard/customers', async (req, reply) =>
      action(reply, '/dashboard/customers', 'Client ajouté', async () => {
        const b = req.body ?? {};
        const name = (b.name ?? '').trim();
        if (!name) throw new HttpError(422, 'Le nom est obligatoire');
        const phone = (b.phone ?? '').replace(/[\s.-]/g, '') || null;
        if (phone && !/^\+\d{8,15}$/.test(phone)) throw new HttpError(422, 'Téléphone au format international, ex. +22370000000');
        const ext = (b.external_id ?? '').trim() || `cli_${Date.now().toString(36)}`;
        await db.query(
          `INSERT INTO customers (org_id, external_id, name, email, phone) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (org_id, external_id) DO UPDATE SET name=EXCLUDED.name, email=EXCLUDED.email, phone=EXCLUDED.phone`,
          [req.org.id, ext, name, (b.email ?? '').trim() || null, phone],
        );
      }));

    // ----- Plans et métriques -----
    d.get('/dashboard/plans', async (req, reply) => {
      const { rows: plans } = await db.query(
        `SELECT p.*, (SELECT string_agg(m.name || ' : ' || c.model, ', ') FROM charges c JOIN billable_metrics m ON m.id=c.billable_metric_id WHERE c.plan_id=p.id) AS usage
           FROM plans p WHERE org_id=$1 ORDER BY created_at DESC`,
        [req.org.id],
      );
      const { rows: metrics } = await db.query('SELECT * FROM billable_metrics WHERE org_id=$1 ORDER BY created_at', [req.org.id]);
      return reply.type('text/html').send(shell(req, '/dashboard/plans', 'Plans tarifaires', html`
        <div class="card"><h2 style="margin-top:0">Nouveau plan</h2><form class="grid" method="post" action="/dashboard/plans">
          <div><label>Nom</label><input name="name" placeholder="Pro mensuel" required></div>
          <div><label>Code</label><input name="code" placeholder="pro_mensuel" required pattern="[A-Za-z0-9_\\-]+"></div>
          <div><label>Périodicité</label><select name="interval"><option value="monthly">Mensuel</option><option value="weekly">Hebdomadaire</option><option value="yearly">Annuel</option></select></div>
          <div><label>Forfait (FCFA)</label><input name="amount" type="number" min="0" step="1" value="15000"></div>
          <div><label>Facturation</label><select name="pay_in_advance"><option value="true">D’avance</option><option value="false">À terme échu</option></select></div>
          <div><label>Essai gratuit (jours)</label><input name="trial_days" type="number" min="0" value="0"></div>
          <div><label>Frais à l’usage (optionnel)</label><select name="metric_code"><option value="">— aucun —</option>${metrics.map((m: any) => html`<option value="${m.code}">${m.name}</option>`)}</select></div>
          <div><label>Prix unitaire (FCFA)</label><input name="unit_amount" type="number" min="0" step="1" placeholder="ex. 25"></div>
          <div><label>Unités offertes</label><input name="free_units" type="number" min="0" value="0"></div>
          <div><button>Créer le plan</button></div></form></div>
        <table><tr><th>Plan</th><th>Code</th><th>Périodicité</th><th class="n">Forfait</th><th>Usage</th><th>Essai</th></tr>
        ${plans.map((p: any) => html`<tr><td>${p.name}</td><td><code>${p.code}</code></td><td>${INTERVAL_FR[p.interval]} · ${p.pay_in_advance ? 'd’avance' : 'à terme échu'}</td><td class="n">${fcfa(p.amount)}</td><td>${p.usage ?? html`<span class="mut">—</span>`}</td><td>${p.trial_days ? `${p.trial_days} j` : '—'}</td></tr>`)}
        ${plans.length === 0 ? html`<tr><td colspan="6" class="mut">Aucun plan.</td></tr>` : ''}</table>
        <h2>Métriques d’usage</h2><p class="mut">Ce que vous facturez à la consommation (SMS envoyés, transactions, Go…), alimenté par l’API <code>POST /v1/events</code>.</p>
        <div class="card"><form class="grid" method="post" action="/dashboard/metrics">
          <div><label>Nom</label><input name="name" placeholder="SMS envoyés" required></div>
          <div><label>Code</label><input name="code" placeholder="sms" required pattern="[A-Za-z0-9_\\-]+"></div>
          <div><label>Agrégation</label><select name="aggregation"><option value="count">Nombre d’événements</option><option value="sum">Somme d’un champ</option><option value="max">Maximum d’un champ</option><option value="unique_count">Valeurs distinctes</option></select></div>
          <div><label>Champ (sauf « nombre »)</label><input name="field_name" placeholder="ex. quantite"></div>
          <div><button class="sec">Ajouter la métrique</button></div></form></div>
        <table><tr><th>Métrique</th><th>Code</th><th>Agrégation</th></tr>${metrics.map((m: any) => html`<tr><td>${m.name}</td><td><code>${m.code}</code></td><td>${m.aggregation}${m.field_name ? html` sur <code>${m.field_name}</code>` : ''}</td></tr>`)}
        ${metrics.length === 0 ? html`<tr><td colspan="3" class="mut">Aucune métrique.</td></tr>` : ''}</table>`));
    });

    d.post<{ Body: Record<string, string> }>('/dashboard/plans', async (req, reply) =>
      action(reply, '/dashboard/plans', 'Plan créé', async () => {
        const b = req.body ?? {};
        const res = await app.inject({
          method: 'POST',
          url: '/v1/plans',
          headers: { authorization: `Bearer ${req.org.api_key}` },
          payload: {
            name: b.name,
            code: b.code,
            interval: b.interval,
            amount: Number.isNaN(num(b.amount)) ? 0 : num(b.amount),
            pay_in_advance: b.pay_in_advance !== 'false',
            trial_days: Number.isNaN(num(b.trial_days)) ? 0 : num(b.trial_days),
            charges: b.metric_code
              ? [{ billable_metric_code: b.metric_code, model: 'standard', properties: { unit_amount: num(b.unit_amount) || 0, free_units: num(b.free_units) || 0 } }]
              : [],
          },
        });
        if (res.statusCode >= 400) throw new HttpError(res.statusCode, JSON.parse(res.body).message);
      }));

    d.post<{ Body: Record<string, string> }>('/dashboard/metrics', async (req, reply) =>
      action(reply, '/dashboard/plans', 'Métrique créée', async () => {
        const b = req.body ?? {};
        const res = await app.inject({
          method: 'POST',
          url: '/v1/billable_metrics',
          headers: { authorization: `Bearer ${req.org.api_key}` },
          payload: { name: b.name, code: b.code, aggregation: b.aggregation, field_name: b.field_name || null },
        });
        if (res.statusCode >= 400) throw new HttpError(res.statusCode, JSON.parse(res.body).message);
      }));

    // ----- Abonnements -----
    d.get('/dashboard/subscriptions', async (req, reply) => {
      const { rows } = await db.query(
        `SELECT s.*, c.name AS customer_name, p.name AS plan_name, p.amount, p.interval FROM subscriptions s
           JOIN customers c ON c.id=s.customer_id JOIN plans p ON p.id=s.plan_id WHERE s.org_id=$1 ORDER BY s.created_at DESC`,
        [req.org.id],
      );
      const { rows: customers } = await db.query('SELECT external_id, name FROM customers WHERE org_id=$1 ORDER BY name', [req.org.id]);
      const { rows: plans } = await db.query('SELECT code, name, amount FROM plans WHERE org_id=$1 ORDER BY name', [req.org.id]);
      return reply.type('text/html').send(shell(req, '/dashboard/subscriptions', 'Abonnements', html`
        ${customers.length && plans.length
          ? html`<div class="card"><form class="grid" method="post" action="/dashboard/subscriptions">
              <div><label>Client</label><select name="customer">${customers.map((c: any) => html`<option value="${c.external_id}">${c.name}</option>`)}</select></div>
              <div><label>Plan</label><select name="plan">${plans.map((p: any) => html`<option value="${p.code}">${p.name} — ${fcfa(p.amount)}</option>`)}</select></div>
              <div><button>Abonner</button></div></form></div>`
          : html`<div class="card mut">Ajoutez d’abord un <a href="/dashboard/customers">client</a> et un <a href="/dashboard/plans">plan</a>.</div>`}
        <table><tr><th>Client</th><th>Plan</th><th>Statut</th><th>Période en cours</th><th></th></tr>
        ${rows.map((s: any) => html`<tr><td>${s.customer_name}</td><td>${s.plan_name} <span class="mut">${fcfa(s.amount)} / ${INTERVAL_FR[s.interval].toLowerCase()}</span></td>
          <td>${tag(s.status)}${s.trial_ends_at && new Date(s.trial_ends_at) > new Date() ? html` <span class="tag">Essai</span>` : ''}</td>
          <td>${s.status === 'canceled' ? `Résilié le ${frDate(s.canceled_at)}` : `${frDate(s.current_period_start)} → ${frDate(s.current_period_end)}`}</td>
          <td class="right">${s.status !== 'canceled' ? html`<form method="post" action="/dashboard/subscriptions/${s.external_id}/cancel" onsubmit="return confirm('Résilier cet abonnement ?')"><button class="small sec">Résilier</button></form>` : ''}</td></tr>`)}
        ${rows.length === 0 ? html`<tr><td colspan="5" class="mut">Aucun abonnement.</td></tr>` : ''}</table>`));
    });

    d.post<{ Body: Record<string, string> }>('/dashboard/subscriptions', async (req, reply) =>
      action(reply, '/dashboard/subscriptions', 'Abonnement créé', () =>
        createSubscription(db, req.org.id, {
          customerExternalId: req.body?.customer ?? '',
          planCode: req.body?.plan ?? '',
          externalId: `sub_${Date.now().toString(36)}`,
        })));

    d.post<{ Params: { id: string } }>('/dashboard/subscriptions/:id/cancel', async (req, reply) =>
      action(reply, '/dashboard/subscriptions', 'Abonnement résilié', () => cancelSubscription(db, req.org.id, req.params.id)));

    // ----- Factures -----
    d.get<{ Querystring: { status?: string } }>('/dashboard/invoices', async (req, reply) => {
      const f = req.query.status;
      const where = f === 'late' ? `AND i.status='finalized' AND i.due_date < now()` : f && ['finalized', 'paid', 'voided'].includes(f) ? `AND i.status='${f}'` : '';
      const { rows } = await db.query(
        `SELECT i.*, c.name AS customer_name FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.org_id=$1 ${where} ORDER BY i.issued_at DESC LIMIT 300`,
        [req.org.id],
      );
      const { rows: customers } = await db.query('SELECT external_id, name FROM customers WHERE org_id=$1 ORDER BY name', [req.org.id]);
      const filters = [['', 'Toutes'], ['finalized', 'À payer'], ['late', 'En retard'], ['paid', 'Payées'], ['voided', 'Annulées']];
      return reply.type('text/html').send(shell(req, '/dashboard/invoices', 'Factures', html`
        ${customers.length
          ? html`<div class="card"><h2 style="margin-top:0">Facture ponctuelle</h2><form class="grid" method="post" action="/dashboard/invoices">
              <div><label>Client</label><select name="customer">${customers.map((c: any) => html`<option value="${c.external_id}">${c.name}</option>`)}</select></div>
              <div style="grid-column:span 2"><label>Désignation</label><input name="description" placeholder="Installation réseau — site de Kalaban" required></div>
              <div><label>Quantité</label><input name="quantity" type="number" min="1" step="any" value="1"></div>
              <div><label>Prix unitaire (FCFA)</label><input name="unit_amount" type="number" min="1" step="1" required></div>
              <div><button>Émettre et envoyer</button></div></form></div>`
          : ''}
        <div class="row" style="margin-bottom:10px">${filters.map(([v, l]) => html`<a class="btn ${(f ?? '') === v ? '' : 'sec'}" style="padding:6px 12px" href="/dashboard/invoices${v ? `?status=${v}` : ''}">${l}</a>`)}</div>
        ${invoiceTable(rows)}`));
    });

    d.post<{ Body: Record<string, string> }>('/dashboard/invoices', async (req, reply) =>
      action(reply, '/dashboard/invoices', 'Facture émise et envoyée au client', () =>
        createOneOffInvoice(db, req.org.id, req.body?.customer ?? '', [
          { description: (req.body?.description ?? '').trim() || 'Prestation', quantity: num(req.body?.quantity) || 1, unit_amount: Math.round(num(req.body?.unit_amount) || 0) },
        ])));

    d.get<{ Params: { id: string } }>('/dashboard/invoices/:id', async (req, reply) => {
      const { rows } = await db.query(
        `SELECT i.*, c.name AS customer_name, c.phone, c.email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.org_id=$1 AND i.id::text=$2`,
        [req.org.id, req.params.id],
      );
      const inv = rows[0];
      if (!inv) return go(reply, '/dashboard/invoices', 'err', 'Facture introuvable');
      const [{ rows: lines }, { rows: pays }, { rows: msgs }] = await Promise.all([
        db.query('SELECT * FROM invoice_lines WHERE invoice_id=$1', [inv.id]),
        db.query('SELECT * FROM payments WHERE invoice_id=$1 ORDER BY created_at DESC', [inv.id]),
        db.query('SELECT * FROM notifications WHERE invoice_id=$1 ORDER BY created_at DESC', [inv.id]),
      ]);
      const link = payLink(inv.pay_token);
      return reply.type('text/html').send(shell(req, '/dashboard/invoices', `Facture ${inv.number}`, html`
        <div class="card"><div class="row" style="justify-content:space-between">
          <div><div class="mut">Client</div><b>${inv.customer_name}</b> <span class="mut">${inv.phone ?? inv.email ?? ''}</span></div>
          <div class="right"><div style="font-size:26px;font-weight:800">${fcfa(inv.total)}</div>${tag(inv.status, inv.due_date)} <span class="mut">échéance ${frDate(inv.due_date)}</span></div></div>
          <p>Lien de paiement : <code>${link}</code> <a href="${link}" target="_blank">ouvrir ↗</a></p>
          ${inv.status === 'finalized'
            ? html`<div class="row">
                <form method="post" action="/dashboard/invoices/${inv.id}/remind"><button class="sec">Renvoyer le lien (WhatsApp)</button></form>
                <form method="post" action="/dashboard/invoices/${inv.id}/cash" onsubmit="return confirm('Confirmer l’encaissement hors ligne ?')"><button class="sec">Marquer payée (espèces)</button></form>
                <form method="post" action="/dashboard/invoices/${inv.id}/void" onsubmit="return confirm('Annuler cette facture ?')"><button class="sec" style="color:var(--red);border-color:var(--red)">Annuler</button></form></div>`
            : ''}</div>
        <table><tr><th>Désignation</th><th class="n">Qté</th><th class="n">Montant</th></tr>
          ${lines.map((l: any) => html`<tr><td>${l.description}</td><td class="n">${l.quantity}</td><td class="n">${fcfa(l.amount)}</td></tr>`)}
          <tr><th colspan="2">Total</th><th class="n">${fcfa(inv.total)}</th></tr></table>
        <h2>Paiements</h2><table><tr><th>Date</th><th>Moyen</th><th>Statut</th><th>Référence</th><th class="n">Montant</th></tr>
          ${pays.map((p: any) => html`<tr><td>${frDate(p.created_at)}</td><td>${PROVIDER_FR[p.provider] ?? p.provider}</td><td>${tag(p.status)}</td><td><code>${p.provider_ref ?? '—'}</code></td><td class="n">${fcfa(p.amount)}</td></tr>`)}
          ${pays.length === 0 ? html`<tr><td colspan="5" class="mut">Aucune tentative de paiement.</td></tr>` : ''}</table>
        <h2>Messages envoyés</h2><table><tr><th>Date</th><th>Canal</th><th>Message</th></tr>
          ${msgs.map((m: any) => html`<tr><td style="white-space:nowrap">${frDate(m.created_at)}</td><td>${m.channel} ${tag(m.status)}</td><td>${m.message}</td></tr>`)}</table>`));
    });

    d.post<{ Params: { id: string } }>('/dashboard/invoices/:id/remind', async (req, reply) =>
      action(reply, `/dashboard/invoices/${req.params.id}`, 'Relance envoyée', async () => {
        if (!(await sendManualReminder(db, req.org.id, req.params.id))) throw new HttpError(409, 'Facture non relançable');
      }));
    d.post<{ Params: { id: string } }>('/dashboard/invoices/:id/cash', async (req, reply) =>
      action(reply, `/dashboard/invoices/${req.params.id}`, 'Paiement enregistré', () => recordManualPayment(db, req.org.id, req.params.id)));
    d.post<{ Params: { id: string } }>('/dashboard/invoices/:id/void', async (req, reply) =>
      action(reply, `/dashboard/invoices/${req.params.id}`, 'Facture annulée', async () => {
        const { rowCount } = await db.query(`UPDATE invoices SET status='voided' WHERE org_id=$1 AND id::text=$2 AND status='finalized'`, [req.org.id, req.params.id]);
        if (!rowCount) throw new HttpError(409, 'Seule une facture non payée peut être annulée');
      }));

    // ----- Messages -----
    d.get('/dashboard/messages', async (req, reply) => {
      const { rows } = await db.query(
        `SELECT n.*, c.name AS customer_name FROM notifications n LEFT JOIN customers c ON c.id=n.customer_id WHERE n.org_id=$1 ORDER BY n.created_at DESC LIMIT 200`,
        [req.org.id],
      );
      return reply.type('text/html').send(shell(req, '/dashboard/messages', 'Messages aux clients', html`
        ${config.notifier.mode === 'log' ? html`<div class="flash" style="background:#fff4dc;color:#93590b">Mode simulation : les messages sont enregistrés ici mais pas encore envoyés. Branchez un fournisseur WhatsApp/SMS pour l’envoi réel.</div>` : ''}
        <table><tr><th>Date</th><th>Client</th><th>Canal</th><th>Message</th></tr>
        ${rows.map((m: any) => html`<tr><td style="white-space:nowrap">${frDate(m.created_at)}</td><td>${m.customer_name ?? ''}<div class="mut">${m.recipient}</div></td><td>${m.channel}</td><td>${m.message}</td></tr>`)}
        ${rows.length === 0 ? html`<tr><td colspan="4" class="mut">Aucun message.</td></tr>` : ''}</table>`));
    });

    // ----- Paramètres -----
    d.get('/dashboard/settings', async (req, reply) => {
      const o = req.org;
      const { rows: deliveries } = await db.query(
        `SELECT * FROM webhook_deliveries WHERE org_id=$1 ORDER BY created_at DESC LIMIT 15`,
        [o.id],
      );
      const curl = `curl -X POST ${config.publicUrl}/v1/customers \\
  -H "Authorization: Bearer ${o.api_key}" \\
  -H "Content-Type: application/json" \\
  -d '{"external_id":"client_001","name":"Boutique Awa","phone":"+22370000000"}'`;
      return reply.type('text/html').send(shell(req, '/dashboard/settings', 'Paramètres', html`
        <div class="card"><h2 style="margin-top:0">Clé API</h2><p><code>${o.api_key}</code></p>
          <form method="post" action="/dashboard/settings/rotate-key" onsubmit="return confirm('L’ancienne clé cessera de fonctionner. Continuer ?')"><button class="small sec">Régénérer la clé</button></form>
          <h2>Premier appel</h2><pre class="mono" style="display:block;padding:12px;white-space:pre-wrap">${curl}</pre>
          <p class="mut">Référence complète : voir le README (clients, plans, abonnements, événements d’usage, factures).</p></div>
        <div class="card"><h2 style="margin-top:0">Facturation et webhooks</h2><form class="grid" method="post" action="/dashboard/settings">
          <div style="grid-column:span 2"><label>URL de webhook (vos serveurs)</label><input name="webhook_url" type="url" value="${o.webhook_url ?? ''}" placeholder="https://monapp.ml/webhooks/nafa"></div>
          <div><label>Délai de paiement (jours)</label><input name="net_payment_days" type="number" min="0" max="90" value="${o.net_payment_days}"></div>
          <div><button>Enregistrer</button></div></form>
          <p class="mut">Secret de signature (en-tête <code>X-Nafa-Signature</code>) : <code>${o.webhook_secret}</code></p>
          ${deliveries.length
            ? html`<table><tr><th>Date</th><th>Événement</th><th>Statut</th><th>Tentatives</th><th>Erreur</th></tr>
              ${deliveries.map((w: any) => html`<tr><td>${frDate(w.created_at)}</td><td><code>${w.event_type}</code></td><td>${tag(w.status)}</td><td>${w.attempts}</td><td class="mut">${w.last_error ?? ''}</td></tr>`)}</table>`
            : ''}</div>
        <div class="card"><h2 style="margin-top:0">Moyens de paiement</h2>
          <p>Wave : <b>${config.wave.mode === 'live' ? 'production' : 'bac à sable'}</b> · Orange Money : <b>${config.orangeMoney.mode === 'live' ? 'production' : 'bac à sable'}</b></p>
          <p class="mut">Le passage en production se fait par variables d’environnement (WAVE_MODE=live, OM_MODE=live et clés marchands).</p></div>`));
    });

    d.post<{ Body: Record<string, string> }>('/dashboard/settings', async (req, reply) =>
      action(reply, '/dashboard/settings', 'Paramètres enregistrés', async () => {
        const url = (req.body?.webhook_url ?? '').trim();
        if (url) assertWebhookUrl(url);
        const days = Math.min(90, Math.max(0, Math.round(num(req.body?.net_payment_days) || 0)));
        await db.query('UPDATE organizations SET webhook_url=$2, net_payment_days=$3 WHERE id=$1', [req.org.id, url || null, days]);
      }));

    d.post('/dashboard/settings/rotate-key', async (req, reply) =>
      action(reply, '/dashboard/settings', 'Nouvelle clé API générée', () => rotateApiKey(db, req.org.id)));
  });

  function invoiceTable(rows: any[]): Safe {
    return html`<table><tr><th>N°</th><th>Client</th><th>Émise</th><th>Échéance</th><th>Statut</th><th class="n">Montant</th></tr>
      ${rows.map((i: any) => html`<tr><td><a href="/dashboard/invoices/${i.id}">${i.number}</a></td><td>${i.customer_name}</td><td>${frDate(i.issued_at)}</td><td>${frDate(i.due_date)}</td><td>${tag(i.status, i.due_date)}</td><td class="n">${fcfa(i.total)}</td></tr>`)}
      ${rows.length === 0 ? html`<tr><td colspan="6" class="mut">Aucune facture.</td></tr>` : ''}</table>`;
  }
}

