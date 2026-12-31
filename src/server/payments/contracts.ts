export interface PaymentHoldResult {
  reference: string;
  status: string;
  amount: number;
}

export interface PaymentReleaseResult {
  reference: string;
  status: string;
  amount: number | null;
}

export interface PaymentRefundResult {
  reference: string;
  status: string;
  amount: number | null;
}

export interface PaymentSubscribeResult {
  reference: string;
  status: string;
  plan: string;
}

/**
 * Exact port of App\Contracts\PaymentProvider:
 *   hold(float $amount, string $reference): array
 *   release(string $reference, ?float $amount = null): array
 *   refund(string $reference, ?float $amount = null): array
 *   subscribe(string $plan, string $reference): array
 * Pure, synchronous operations returning provider result records — never HTTP side effects hidden inside.
 */
export interface PaymentProvider {
  readonly driver: string;
  hold(amount: number, reference: string): PaymentHoldResult;
  release(reference: string, amount?: number | null): PaymentReleaseResult;
  refund(reference: string, amount?: number | null): PaymentRefundResult;
  subscribe(plan: string, reference: string): PaymentSubscribeResult;
}
