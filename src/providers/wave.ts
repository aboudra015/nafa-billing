import { config } from '../config.js';
import { hmacHex, safeEqual, token } from '../util.js';
import type { CheckoutInput, CheckoutResult, PaymentProvider } from './types.js';

/**
 * Connecteur Wave (API Checkout).
 * - sandbox : simulateur intégré (/sandbox/wave/:ref), aucun appel externe.
 * - live    : POST /v1/checkout/sessions. ⚠️ Vérifier les champs exacts avec la doc marchand Wave
 *             (https://docs.wave.com/checkout) au moment de l'activation des clés.
 */
export const wave: PaymentProvider = {
  name: 'wave',
  label: 'Wave',
  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    if (config.wave.mode === 'sandbox') {
      const ref = token('cos-sbx-', 12);
      return {
        providerRef: ref,
        checkoutUrl: `${config.publicUrl}/sandbox/wave/${ref}`,
        raw: { sandbox: true, amount: input.amount },
      };
    }
    const res = await fetch(`${config.wave.apiBase}/v1/checkout/sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.wave.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        amount: String(input.amount),
        currency: 'XOF',
        client_reference: input.paymentId,
        success_url: input.successUrl,
        error_url: input.cancelUrl,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Wave a refusé la session (${res.status}) : ${JSON.stringify(body).slice(0, 300)}`);
    return { providerRef: body.id, checkoutUrl: body.wave_launch_url, raw: body };
  },
};

/** Vérifie l'en-tête Wave-Signature : "t=<ts>,v1=<hmac_sha256(secret, ts + body)>". */
export function verifyWaveSignature(header: string | undefined, rawBody: string, secret = config.wave.webhookSecret): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const i = kv.indexOf('=');
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
    }),
  );
  const ts = parts.t;
  const sigs = header
    .split(',')
    .filter((kv) => kv.trim().startsWith('v1='))
    .map((kv) => kv.trim().slice(3));
  if (!secret || !ts || !/^\d{1,12}$/.test(ts) || sigs.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // anti-rejeu : 5 minutes
  const expected = hmacHex(secret, ts + rawBody);
  return sigs.some((s) => safeEqual(s, expected));
}

export function signWaveSandbox(rawBody: string, secret = config.wave.webhookSecret): string {
  const ts = Math.floor(Date.now() / 1000);
  return `t=${ts},v1=${hmacHex(secret, ts + rawBody)}`;
}

/** Interprète un événement Wave en statut de paiement. */
export function parseWaveEvent(
  evt: any,
): { providerRef: string; status: 'succeeded' | 'failed'; amount?: number; currency?: string } | null {
  const s = evt?.data;
  if (typeof s?.id !== 'string' || !s.id) return null;
  const amount = s.amount !== undefined && s.amount !== null ? Number(s.amount) : undefined;
  const currency = typeof s.currency === 'string' ? s.currency : undefined;
  if (evt.type === 'checkout.session.completed' && (s.payment_status ?? 'succeeded') === 'succeeded')
    return { providerRef: s.id, status: 'succeeded', amount, currency };
  if (evt.type === 'checkout.session.payment_failed' || s.payment_status === 'failed')
    return { providerRef: s.id, status: 'failed', amount, currency };
  return null;
}
