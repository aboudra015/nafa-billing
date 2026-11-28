import { wave } from './wave.js';
import { orangeMoney } from './orangeMoney.js';
import type { PaymentProvider, ProviderName } from './types.js';
import { providerEnabled } from '../config.js';

export const providers: Record<ProviderName, PaymentProvider> = {
  wave,
  orange_money: orangeMoney,
};

export function getProvider(name: string): PaymentProvider | null {
  if (!Object.hasOwn(providers, name) || !providerEnabled(name)) return null;
  return (providers as Record<string, PaymentProvider>)[name];
}

export type { PaymentProvider, ProviderName } from './types.js';
