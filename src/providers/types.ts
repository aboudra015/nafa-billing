export type ProviderName = 'wave' | 'orange_money';

export interface CheckoutInput {
  paymentId: string;
  amount: number; // XOF
  invoiceNumber: string;
  successUrl: string;
  cancelUrl: string;
  notifyUrl: string;
}

export interface CheckoutResult {
  providerRef: string;
  checkoutUrl: string;
  raw: Record<string, unknown>;
}

export interface PaymentProvider {
  name: ProviderName;
  label: string;
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
}
