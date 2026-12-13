type PaymentVerificationSource = Record<string, unknown>;

export interface MinimalPaymentVerification {
  id: string | number | null;
  status: string | null;
  reference: string | null;
  amount: number | null;
  currency: string | null;
  paid_at: string | null;
  channel: string | null;
  gateway_response: string | null;
}

function asRecord(value: unknown): PaymentVerificationSource | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as PaymentVerificationSource)
    : null;
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function normalisePaymentGatewayResponse(status: unknown): string | null {
  switch (status) {
    case 'success':
      return 'Successful';
    case 'failed':
      return 'Failed';
    case 'abandoned':
      return 'Abandoned';
    case 'pending':
      return 'Pending';
    default:
      return typeof status === 'string' && status.length > 0 ? status : null;
  }
}

export function toMinimalPaymentVerification(
  value: unknown
): MinimalPaymentVerification | null {
  const source = asRecord(value);
  if (!source) return null;

  const idValue = source.id;
  const id =
    typeof idValue === 'string' || typeof idValue === 'number' ? idValue : null;
  const status = asStringOrNull(source.status);

  return {
    id,
    status,
    reference: asStringOrNull(source.reference),
    amount: asNumberOrNull(source.amount),
    currency: asStringOrNull(source.currency),
    paid_at: asStringOrNull(source.paid_at),
    channel: asStringOrNull(source.channel),
    gateway_response:
      normalisePaymentGatewayResponse(status) ??
      asStringOrNull(source.gateway_response),
  };
}
