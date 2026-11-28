import { randomBytes } from 'node:crypto';

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Variable d'environnement manquante : ${name}`);
  return v;
}

export type ProviderMode = 'sandbox' | 'live';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: env('DATABASE_URL', 'postgres://postgres@localhost:5432/nafa'),
  // URL publique de l'app (pour les liens de paiement et les callbacks opérateurs)
  // Render fournit RENDER_EXTERNAL_URL et Railway RAILWAY_PUBLIC_DOMAIN : rien à configurer sur ces plateformes.
  publicUrl: env(
    'PUBLIC_URL',
    process.env.RENDER_EXTERNAL_URL ??
      (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${process.env.PORT ?? 3000}`),
  ).replace(/\/$/, ''),
  sessionSecret: env('SESSION_SECRET', 'dev-only-change-me-dev-only-change-me'),
  // Intervalle du planificateur (facturation, relances, webhooks)
  schedulerIntervalMs: Number(process.env.SCHEDULER_INTERVAL_MS ?? 60_000),
  schedulerEnabled: (process.env.SCHEDULER_ENABLED ?? 'true') === 'true',
  // Relances : jours après l'échéance
  dunningDays: (process.env.DUNNING_DAYS ?? '1,3,7').split(',').map((d) => Number(d.trim())).filter((d) => d >= 0),
  wave: {
    mode: (process.env.WAVE_MODE ?? 'sandbox') as ProviderMode,
    apiKey: process.env.WAVE_API_KEY ?? '',
    // En bac à sable, un secret aléatoire par démarrage : jamais de secret connu/par défaut.
    webhookSecret: process.env.WAVE_WEBHOOK_SECRET || '',
    apiBase: process.env.WAVE_API_BASE ?? 'https://api.wave.com',
  },
  orangeMoney: {
    mode: (process.env.OM_MODE ?? 'sandbox') as ProviderMode,
    clientId: process.env.OM_CLIENT_ID ?? '',
    clientSecret: process.env.OM_CLIENT_SECRET ?? '',
    merchantKey: process.env.OM_MERCHANT_KEY ?? '',
    // ex. "ml" pour le Mali, "sn" pour le Sénégal, "dev" pour le bac à sable Orange
    country: process.env.OM_COUNTRY ?? 'dev',
    apiBase: process.env.OM_API_BASE ?? 'https://api.orange.com',
  },
  // Nombre de proxys de confiance devant l'app (Render/Railway : 1). Évite l'usurpation d'IP via X-Forwarded-For.
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 1),
  notifier: {
    // 'log' = messages enregistrés en base sans envoi réel
    mode: process.env.NOTIFIER_MODE ?? 'log',
  },
};

if (process.env.NODE_ENV === 'production' && (config.sessionSecret.startsWith('dev-only') || config.sessionSecret.length < 32)) {
  throw new Error('SESSION_SECRET doit être défini en production (32 caractères minimum)');
}
for (const [name, mode] of [['WAVE_MODE', config.wave.mode], ['OM_MODE', config.orangeMoney.mode]] as const)
  if (mode !== 'sandbox' && mode !== 'live') throw new Error(`${name} doit valoir "sandbox" ou "live"`);
if (config.wave.mode === 'live') {
  if (!config.wave.apiKey) throw new Error('WAVE_API_KEY est requis quand WAVE_MODE=live');
  if (!config.wave.webhookSecret) throw new Error('WAVE_WEBHOOK_SECRET est requis quand WAVE_MODE=live');
} else if (!config.wave.webhookSecret) {
  config.wave.webhookSecret = randomBytes(32).toString('hex');
}
if (config.orangeMoney.mode === 'live' && (!config.orangeMoney.clientId || !config.orangeMoney.clientSecret || !config.orangeMoney.merchantKey))
  throw new Error('OM_CLIENT_ID, OM_CLIENT_SECRET et OM_MERCHANT_KEY sont requis quand OM_MODE=live');

/**
 * Un simulateur de bac à sable permet à n'importe qui de « payer » une facture sans argent réel.
 * Dès qu'un opérateur est en production, les simulateurs des autres sont donc désactivés :
 * sinon un client pourrait solder une vraie facture via le simulateur.
 */
export const anyLiveProvider = config.wave.mode === 'live' || config.orangeMoney.mode === 'live';
export function providerEnabled(name: string): boolean {
  const mode = name === 'wave' ? config.wave.mode : name === 'orange_money' ? config.orangeMoney.mode : null;
  if (!mode) return false;
  return mode === 'live' || !anyLiveProvider;
}
