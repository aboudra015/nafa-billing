# Nafa Billing

**Facturez. Encaissez par Wave et Orange Money. Relancez automatiquement.**

Nafa Billing est un SaaS de facturation et d'abonnements pour les PME d'Afrique de l'Ouest (zone UEMOA, montants en FCFA). Il s'inspire du modèle de [Lago](https://github.com/getlago/lago) (métriques d'usage, événements, plans hybrides forfait + consommation), mais c'est un code original en Node.js/TypeScript. Il ne reprend aucun code de Lago et n'est donc pas soumis à l'AGPL.

## Fonctionnalités (MVP)

| Domaine | Ce qui est inclus |
|---|---|
| Multi-marchands | Inscription, espace isolé par marchand, clé API, numérotation continue des factures (`PREF-2026-000001`) |
| Clients | Nom, numéro WhatsApp au format international, e-mail |
| Plans | Forfait hebdo, mensuel ou annuel, facturé d'avance ou à terme échu, essai gratuit |
| Usage (à la Lago) | Métriques `count`, `sum`, `max` et `unique_count`, événements idempotents (`transaction_id`), tarifs `standard`, `package` et `graduated` (tranches) |
| Facturation | Cycle automatique avec rattrapage, idempotent ; résiliation avec facture finale ; factures ponctuelles ; annulation |
| Paiement | Page publique par facture avec boutons **Wave** et **Orange Money**, simulateurs en bac à sable, connecteurs « live » prêts |
| Relances | Messages à l'émission, puis à J+1, J+3 et J+7 après l'échéance (configurable). L'abonnement passe en « impayé » après la dernière relance et se réactive au paiement |
| Hors ligne | « Marquer payée (espèces) » depuis le tableau de bord |
| Webhooks sortants | `invoice.created`, `invoice.paid`, `payment.succeeded`, `payment.failed`, `subscription.*`, signés HMAC, avec relances exponentielles |
| Tableau de bord | Encaissé du mois, revenu récurrent mensuel, reste à encaisser, retards, gestion complète en français |

## Démarrage local

Prérequis : Node.js 20 ou plus et PostgreSQL 14 ou plus.

```bash
cp .env.example .env              # puis ajustez DATABASE_URL
npm install
npm run build
npm run seed                      # optionnel : compte de démo demo@nafa.ml / demo12345
npm start                         # http://localhost:3000
```

Les migrations s'appliquent automatiquement au démarrage. En développement, utilisez `npm run dev` pour le rechargement à chaud.

Tests (PostgreSQL requis, base `nafa_test`) :

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5432/nafa_test npm test
```

## Déploiement

### Option A : Render (recommandée)

1. Poussez ce dossier dans un dépôt GitHub (privé de préférence).
2. Sur [dashboard.render.com](https://dashboard.render.com), choisissez **New → Blueprint** et sélectionnez le dépôt.
3. Render lit `render.yaml` et crée la base PostgreSQL ainsi que le service web, avec `SESSION_SECRET` généré automatiquement et l'URL publique déduite automatiquement.
4. Ouvrez l'URL `https://nafa-billing-xxxx.onrender.com`, puis créez votre compte.

Pour un premier test gratuit, passez les deux `plan:` de `render.yaml` à `free`. La base gratuite expire au bout de 30 jours et le service se met en veille après une période d'inactivité.

### Option B : Railway

1. Sur [railway.com](https://railway.com), choisissez **New Project → Deploy from GitHub repo** et sélectionnez le dépôt (le build utilise le `Dockerfile`).
2. Dans le projet, choisissez **+ New → Database → PostgreSQL**.
3. Dans le service web, sous **Variables**, ajoutez :
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `SESSION_SECRET` = une chaîne aléatoire longue (`openssl rand -hex 32`)
   - `NODE_ENV` = `production`
4. Sous **Settings → Networking**, cliquez sur **Generate Domain**. L'URL publique est détectée automatiquement.

### Domaine personnalisé

Ajoutez par exemple `app.nafabilling.com` dans les réglages de la plateforme. Définissez alors `PUBLIC_URL=https://app.nafabilling.com` pour que les liens de paiement et les callbacks utilisent ce domaine.

## Passer les paiements en production

Par défaut, Wave et Orange Money tournent en **bac à sable** : le bouton de paiement ouvre un simulateur qui rejoue exactement le chemin d'un vrai callback (signature comprise). Aucun argent ne circule.

> ⚠️ En bac à sable, **n'importe qui** peut « payer » une facture via le simulateur : n'envoyez pas de vraies factures tant qu'aucun opérateur n'est en production. Dès qu'un opérateur passe en `live`, le simulateur de l'autre est automatiquement désactivé (sinon une vraie facture pourrait être soldée sans argent). En `live`, l'application refuse de démarrer si les clés et le secret de webhook ne sont pas définis.

| Opérateur | Variables | Callback à déclarer chez l'opérateur |
|---|---|---|
| Wave | `WAVE_MODE=live`, `WAVE_API_KEY`, `WAVE_WEBHOOK_SECRET` | `https://<votre-url>/webhooks/wave` |
| Orange Money | `OM_MODE=live`, `OM_CLIENT_ID`, `OM_CLIENT_SECRET`, `OM_MERCHANT_KEY`, `OM_COUNTRY` (`ml`, `sn`, `ci`…) | Transmis automatiquement à chaque paiement (`notif_url`) |

> ⚠️ Les connecteurs « live » suivent la structure publique des API Wave Checkout et Orange Money Web Payment. Validez les noms de champs avec la documentation que chaque opérateur fournit à l'ouverture du compte marchand avant le premier encaissement réel. Ils sont isolés dans `src/providers/`.

## API (v1)

Authentification : `Authorization: Bearer nafa_sk_…`. La clé se trouve dans **Paramètres**.

| Méthode | Chemin | Rôle |
|---|---|---|
| `GET` / `PUT` | `/v1/organization` | Lire le compte ; définir `webhook_url` et `net_payment_days` |
| `POST` / `GET` | `/v1/customers` | Créer ou mettre à jour un client (par `external_id`) ; lister |
| `POST` / `GET` | `/v1/billable_metrics` | Métriques d'usage |
| `POST` / `GET` | `/v1/plans` | Plans avec `charges` à l'usage |
| `POST` / `GET` | `/v1/subscriptions` | Abonner un client |
| `DELETE` | `/v1/subscriptions/:external_id` | Résilier (facture finale) |
| `GET` | `/v1/subscriptions/:external_id/current_usage` | Estimation de la consommation en cours |
| `POST` | `/v1/events`, `/v1/events/batch` | Envoyer de l'usage (idempotent par `transaction_id`) |
| `GET` | `/v1/invoices?status=finalized` | Factures (avec `payment_url`) |
| `POST` | `/v1/invoices` | Facture ponctuelle |
| `POST` | `/v1/invoices/:id/void` | Annuler une facture non payée |
| `POST` | `/v1/billing/run` | Forcer le cycle de facturation (tests) |

Exemple : un plan à 15 000 FCFA par mois avec 200 SMS offerts, puis 20 FCFA par SMS.

```bash
curl -X POST $URL/v1/billable_metrics -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"code":"sms","name":"SMS envoyés","aggregation":"count"}'

curl -X POST $URL/v1/plans -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{
  "code":"essentiel","name":"Essentiel","interval":"monthly","amount":15000,
  "charges":[{"billable_metric_code":"sms","model":"standard","properties":{"unit_amount":20,"free_units":200}}]}'

curl -X POST $URL/v1/subscriptions -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"external_customer_id":"client_001","plan_code":"essentiel","external_id":"sub_001"}'

curl -X POST $URL/v1/events -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"transaction_id":"sms_8841","external_subscription_id":"sub_001","code":"sms"}'
```

### Vérifier les webhooks reçus

L'en-tête `X-Nafa-Signature` a la forme `t=<timestamp>,v1=<signature>`, où `signature = HMAC_SHA256(webhook_secret, "<timestamp>.<corps brut>")`.

```js
const [t, v1] = header.split(',').map((p) => p.split('=')[1]);
const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
const ok =
  Math.abs(Date.now() / 1000 - Number(t)) < 300 && // anti-rejeu : 5 minutes
  v1?.length === expected.length &&
  crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected)); // comparaison à temps constant
```

L'URL de webhook doit être publique (`https://` obligatoire en production) : les adresses internes ou privées sont refusées et les redirections ne sont pas suivies.

## Architecture

```
src/
  app.ts, server.ts, scheduler.ts   serveur Fastify + planificateur (verrou PostgreSQL : multi-instances sûr)
  services/billing.ts               abonnements, cycle de facturation, factures
  services/pricing.ts               modèles de tarification à l'usage
  services/payments.ts              paiements idempotents, encaissement hors ligne
  services/dunning.ts               relances automatiques
  services/notifier.ts              messages WhatsApp/SMS (mode simulation par défaut)
  services/webhooks.ts              webhooks sortants signés avec relances
  providers/                        Wave, Orange Money (bac à sable + live)
  routes/                           API v1, page de paiement + callbacks, tableau de bord
migrations/                         schéma SQL
```

## Prochaines étapes suggérées

1. Envoi réel des messages : WhatsApp Business API ou SMS (Orange SMS API, Twilio), à brancher dans `services/notifier.ts`.
2. Facture PDF téléchargeable, avec le NIF du marchand et les mentions légales.
3. Moov Money et cartes bancaires via un agrégateur (CinetPay, PayDunya…).
4. Rôles utilisateurs (plusieurs comptes par marchand) et journal d'audit.
5. Abonnement de Nafa Billing lui-même… facturé par Nafa Billing.
