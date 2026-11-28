import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { config } from './config.js';
import { hmacHex, HttpError, safeEqual } from './util.js';

// ---------------------------------------------------------------------------
// Limitation de débit (mémoire locale, par instance)
// ---------------------------------------------------------------------------
const buckets = new Map<string, { count: number; reset: number }>();

/** Renvoie false si `key` a dépassé `max` appels sur la fenêtre `windowMs`. */
export function rateLimit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  if (buckets.size > 50_000) for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
  const b = buckets.get(key);
  if (!b || b.reset <= now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  b.count++;
  return b.count <= max;
}

export function resetRateLimits() {
  buckets.clear();
}

// ---------------------------------------------------------------------------
// Messages « flash » signés (empêche l'injection de texte via l'URL)
// ---------------------------------------------------------------------------
export const signMessage = (msg: string) => hmacHex(config.sessionSecret, `flash:${msg}`).slice(0, 32);

export function verifiedMessage(msg: unknown, sig: unknown): string | null {
  if (typeof msg !== 'string' || typeof sig !== 'string' || !msg) return null;
  return safeEqual(sig, signMessage(msg)) ? msg : null;
}

// ---------------------------------------------------------------------------
// Webhooks sortants : protection SSRF
// ---------------------------------------------------------------------------
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]] as const)
  blocked.addSubnet(net, prefix, 'ipv6');

export function isPrivateAddress(addr: string): boolean {
  let a = addr.replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  if (mapped) a = mapped[1];
  const v = isIP(a);
  if (v === 0) return true;
  return blocked.check(a, v === 4 ? 'ipv4' : 'ipv6');
}

/** Validation statique d'une URL de webhook marchand (au moment de l'enregistrement). */
export function assertWebhookUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new HttpError(422, 'URL de webhook invalide', 'invalid_webhook_url');
  }
  const httpsOnly = process.env.NODE_ENV === 'production';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && !httpsOnly))
    throw new HttpError(422, httpsOnly ? 'L’URL de webhook doit être en https://' : 'URL de webhook : http(s) uniquement', 'invalid_webhook_url');
  if (u.username || u.password) throw new HttpError(422, 'URL de webhook : identifiants interdits dans l’URL', 'invalid_webhook_url');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local') ||
      (isIP(host.replace(/^\[|\]$/g, '')) && isPrivateAddress(host)))
    throw new HttpError(422, 'URL de webhook : adresse interne interdite', 'invalid_webhook_url');
  return u;
}

/** fetch() pour les webhooks : URL revalidée, DNS vérifié (pas d'IP interne), pas de redirection suivie. */
export const safeWebhookFetch: typeof fetch = async (input, init) => {
  const u = assertWebhookUrl(String(input));
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error('Adresse de destination interne refusée');
  return fetch(u, { ...init, redirect: 'manual' });
};

// ---------------------------------------------------------------------------
// En-têtes de sécurité + protection CSRF (vérification d'origine)
// ---------------------------------------------------------------------------
const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'", // uniquement les confirmations onsubmit ; aucun script externe autorisé
  "img-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

export function registerSecurity(app: FastifyInstance) {
  const publicOrigin = new URL(config.publicUrl).origin;
  const https = config.publicUrl.startsWith('https://');

  app.addHook('onRequest', async (req) => {
    if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'DELETE') return;
    const path = req.url.split('?')[0];
    // API (clé Bearer) et callbacks opérateurs : pas de cookie, donc pas de CSRF
    if (path.startsWith('/v1/') || path.startsWith('/webhooks/')) return;
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site') throw new HttpError(403, 'Requête inter-sites refusée', 'csrf');
    const origin = req.headers.origin;
    if (origin && origin !== publicOrigin && origin !== `${req.protocol}://${req.host}`)
      throw new HttpError(403, 'Origine de la requête refusée', 'csrf');
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
    if (https) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    const ct = String(reply.getHeader('content-type') ?? '');
    if (ct.startsWith('text/html')) reply.header('content-security-policy', CSP);
    const path = req.url.split('?')[0];
    if (path.startsWith('/dashboard') || path.startsWith('/pay/') || path.startsWith('/v1/') || path.startsWith('/sandbox/'))
      reply.header('cache-control', 'no-store');
    return payload;
  });
}
