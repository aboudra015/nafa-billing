import { wave } from './wave.js';
import { orangeMoney } from './orangeMoney.js';
import type { PaymentProvider, ProviderName } from './types.js';

export const providers: Record<ProviderName, PaymentProvider> = {
  wave,
  orange_money: orangeMoney,
};

export function getProvider(name: string): PaymentProvider | null {
  return (providers as Record<string, PaymentProvider>)[name] ?? null;
}

export type { PaymentProvider, ProviderName } from './types.js';
