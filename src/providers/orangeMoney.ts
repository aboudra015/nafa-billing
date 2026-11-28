import { config } from '../config.js';
import { token } from '../util.js';
import type { CheckoutInput, CheckoutResult, PaymentProvider } from './types.js';

/**
 * Connecteur Orange Money (API Web Payment / M Payment).
 * - sandbox : simulateur intégré (/sandbox/orange-money/:paymentId).
 * - live    : jeton OAuth puis POST /orange-money-webpay/{pays}/v1/webpayment.
 *             ⚠️ Vérifier les champs avec https://developer.orange.com/apis/om-webpay lors de l'activation.
 * La notification de paiement arrive sur notifyUrl et contient le notif_token renvoyé à la création :
 * c'est lui qui authentifie le callback.
 */
let cachedToken: { value: string; exp: number } | null = null;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.exp > Date.now() + 30_000) return cachedToken.value;
  const basic = Buffer.from(`${config.orangeMoney.clientId}:${config.orangeMoney.clientSecret}`).toString('base64');
  const res = await fetch(`${config.orangeMoney.apiBase}/oauth/v3/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(15_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Jeton Orange refusé (${res.status})`);
  cachedToken = { value: body.access_token, exp: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
  return cachedToken.value;
}

export const orangeMoney: PaymentProvider = {
  name: 'orange_money',
  label: 'Orange Money',
  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    if (config.orangeMoney.mode === 'sandbox') {
      const payToken = token('om-sbx-', 12);
      return {
        providerRef: payToken,
        checkoutUrl: `${config.publicUrl}/sandbox/orange-money/${input.paymentId}`,
        raw: { sandbox: true, notif_token: token('', 16), amount: input.amount },
      };
    }
    const res = await fetch(
      `${config.orangeMoney.apiBase}/orange-money-webpay/${config.orangeMoney.country}/v1/webpayment`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          merchant_key: config.orangeMoney.merchantKey,
          currency: config.orangeMoney.country === 'dev' ? 'OUV' : 'XOF',
          order_id: input.paymentId,
          amount: input.amount,
          return_url: input.successUrl,
          cancel_url: input.cancelUrl,
          notif_url: input.notifyUrl,
          lang: 'fr',
          reference: input.invoiceNumber.slice(0, 30),
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok || !body.payment_url) throw new Error(`Orange Money a refusé le paiement (${res.status}) : ${JSON.stringify(body).slice(0, 300)}`);
    return { providerRef: body.pay_token, checkoutUrl: body.payment_url, raw: body };
  },
};
