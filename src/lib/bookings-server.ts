import prisma from '@/lib/prisma';
import { getTodayLagosString, GROOMING_SLOTS } from '@/lib/dates';
import {
  formatNaira,
  GroomingPackage,
  ServiceType,
  SizeTier,
  Species,
} from '@/lib/pricing';
import { selectLatestRelevantPayment } from '@/lib/payments';
import { BookingStatus, PaymentStatus, Prisma } from '@prisma/client';

export const BOOKING_STATUS_VALUES: readonly BookingStatus[] = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'NEEDS_ATTENTION',
  'EXPIRED',
  'COMPLETED',
  'NO_SHOW',
] as const;

export const PAYMENT_STATUS_VALUES: readonly PaymentStatus[] = [
  'INITIATED',
  'SUCCEEDED',
  'FAILED',
  'ABANDONED',
  'DUPLICATE_SUCCESS',
] as const;

export type BookingScope = 'all' | 'upcoming' | 'past';

export interface SafePaymentAttempt {
  id: string;
  reference: string;
  amountKobo: number;
  formattedAmount: string;
  currency: string;
  status: PaymentStatus;
  statusLabel: string;
  statusDescription: string;
  channel: string | null;
  gatewayResponse: string | null;
  initiatedAt: string;
  paidAt: string | null;
  verifiedAt: string | null;
}

export interface CustomerBookingListItem {
  id: string;
  reference: string;
  serviceType: ServiceType;
  serviceLabel: string;
  groomingPackage: GroomingPackage | null;
  slotCode: string | null;
  scheduleText: string;
  startDate: string;
  endDate: string;
  quantity: number;
  petNameSnapshot: string;
  petSpeciesSnapshot: Species;
  petWeightKgSnapshot: number | null;
  sizeTierSnapshot: SizeTier | null;
  unitPriceKobo: number;
  formattedUnitPrice: string;
  totalKobo: number;
  formattedTotal: string;
  currency: string;
  status: BookingStatus;
  statusLabel: string;
  statusDescription: string;
  isUpcoming: boolean;
  holdExpiresAt: string | null;
  isHoldActive: boolean;
  canRetryPayment: boolean;
  confirmedAt: string | null;
  createdAt: string;
  paymentAttemptsCount: number;
  latestPayment: SafePaymentAttempt | null;
}

export interface CustomerBookingDetail extends CustomerBookingListItem {
  payments: SafePaymentAttempt[];
}

export interface CustomerPaymentHistoryItem extends SafePaymentAttempt {
  bookingId: string;
  bookingReference: string;
  serviceType: ServiceType;
  serviceLabel: string;
  petNameSnapshot: string;
  startDate: string;
  endDate: string;
  scheduleText: string;
  bookingStatus: BookingStatus;
  bookingStatusLabel: string;
}

export interface CustomerBookingsListResult {
  todayLagos: string;
  totalAllCount: number;
  upcomingCount: number;
  pastCount: number;
  bookings: CustomerBookingListItem[];
  pagination: {
    page: number;
    limit: number;
    totalCount: number;
    totalPages: number;
  };
}

export interface CustomerPaymentHistoryResult {
  payments: CustomerPaymentHistoryItem[];
  pagination: {
    page: number;
    limit: number;
    totalCount: number;
    totalPages: number;
  };
}

/**
 * Explicit Prisma select allowlists.
 * Sensitive internal fields (`idempotencyKey`, `accessCode`, `verifySummary`, WebhookEvent)
 * are intentionally omitted.
 */
export const SAFE_PAYMENT_SELECT = {
  id: true,
  reference: true,
  amountKobo: true,
  currency: true,
  status: true,
  channel: true,
  gatewayResponse: true,
  initiatedAt: true,
  paidAt: true,
  verifiedAt: true,
} satisfies Prisma.PaymentSelect;

export const SAFE_BOOKING_SELECT = {
  id: true,
  reference: true,
  serviceType: true,
  groomingPackage: true,
  slotCode: true,
  status: true,
  startDate: true,
  endDate: true,
  quantity: true,
  petNameSnapshot: true,
  petSpeciesSnapshot: true,
  petWeightKgSnapshot: true,
  sizeTierSnapshot: true,
  unitPriceKobo: true,
  totalKobo: true,
  currency: true,
  holdExpiresAt: true,
  confirmedAt: true,
  createdAt: true,
  payments: {
    orderBy: { initiatedAt: 'desc' as const },
    select: SAFE_PAYMENT_SELECT,
  },
} satisfies Prisma.BookingSelect;

type SelectedPaymentRow = Prisma.PaymentGetPayload<{ select: typeof SAFE_PAYMENT_SELECT }>;
type SelectedBookingRow = Prisma.BookingGetPayload<{ select: typeof SAFE_BOOKING_SELECT }>;

export function toLagosDateString(dateOrIso: Date | string): string {
  if (typeof dateOrIso === 'string') {
    return dateOrIso.split('T')[0];
  }
  return dateOrIso.toISOString().split('T')[0];
}

export function formatLagosDateDisplay(dateStr: string): string {
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    if (!y || !m || !d) return dateStr;
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  } catch {
    return dateStr;
  }
}

export function formatLagosDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Africa/Lagos',
    });
  } catch {
    return iso;
  }
}

export function formatServiceLabel(input: {
  serviceType: ServiceType | string;
  groomingPackage?: GroomingPackage | string | null;
}): string {
  if (input.serviceType === 'GROOMING') {
    const pkg = input.groomingPackage ? ` · ${input.groomingPackage}` : '';
    return `Grooming${pkg}`;
  }
  if (input.serviceType === 'DAYCARE') return 'Daycare';
  return 'Boarding';
}

export function formatScheduleText(input: {
  serviceType: ServiceType | string;
  startDate: string;
  endDate: string;
  quantity: number;
  slotCode?: string | null;
}): string {
  if (input.serviceType === 'GROOMING') {
    const slotObj = GROOMING_SLOTS.find((s) => s.slotCode === input.slotCode);
    return slotObj
      ? `${input.startDate} · ${slotObj.label}`
      : `${input.startDate}${input.slotCode ? ` · ${input.slotCode}` : ''}`;
  }
  if (input.serviceType === 'DAYCARE') {
    return input.startDate === input.endDate
      ? `${input.startDate} (1 day · 8 AM – 8 PM)`
      : `${input.startDate} to ${input.endDate} (${input.quantity} days)`;
  }
  return `${input.startDate} to ${input.endDate} (${input.quantity} night${
    input.quantity === 1 ? '' : 's'
  })`;
}

export function getBookingStatusMeta(status: BookingStatus): {
  label: string;
  description: string;
} {
  switch (status) {
    case 'CONFIRMED':
      return {
        label: 'Confirmed',
        description: 'Payment has been verified and your pet care reservation is locked in.',
      };
    case 'PENDING_PAYMENT':
      return {
        label: 'Pending Payment',
        description:
          'Capacity is temporarily held while awaiting verified Paystack payment confirmation.',
      };
    case 'NEEDS_ATTENTION':
      return {
        label: 'Needs Attention',
        description:
          'Payment was verified after the capacity hold elapsed and those dates were full. Our Victoria Island desk will coordinate new dates.',
      };
    case 'EXPIRED':
      return {
        label: 'Expired',
        description:
          'The payment hold window elapsed without confirmed payment, so the held capacity was released.',
      };
    case 'COMPLETED':
      return {
        label: 'Completed',
        description: 'This service visit has been completed.',
      };
    case 'NO_SHOW':
      return {
        label: 'No-Show',
        description: 'The scheduled visit window closed without check-in.',
      };
  }
}

export function getPaymentStatusMeta(status: PaymentStatus): {
  label: string;
  description: string;
} {
  switch (status) {
    case 'SUCCEEDED':
      return {
        label: 'Succeeded',
        description: 'Payment successful and verified.',
      };
    case 'INITIATED':
      return {
        label: 'Initiated',
        description: 'Payment attempt started; awaiting confirmation.',
      };
    case 'FAILED':
      return {
        label: 'Failed',
        description: 'Payment attempt unsuccessful.',
      };
    case 'ABANDONED':
      return {
        label: 'Abandoned',
        description: 'Checkout attempt was not completed.',
      };
    case 'DUPLICATE_SUCCESS':
      return {
        label: 'Duplicate Success',
        description: 'Duplicate successful payment flagged for review.',
      };
  }
}

export function serializeSafePayment(row: SelectedPaymentRow): SafePaymentAttempt {
  const meta = getPaymentStatusMeta(row.status);
  return {
    id: row.id,
    reference: row.reference,
    amountKobo: row.amountKobo,
    formattedAmount: formatNaira(row.amountKobo),
    currency: row.currency,
    status: row.status,
    statusLabel: meta.label,
    statusDescription: meta.description,
    channel: row.channel,
    gatewayResponse: row.gatewayResponse,
    initiatedAt: row.initiatedAt.toISOString(),
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
  };
}

/**
 * Upcoming / Active vs. Past partitioning in Africa/Lagos calendar dates:
 * - Upcoming / Active: PENDING_PAYMENT, NEEDS_ATTENTION, or CONFIRMED where endDate >= todayLagos
 * - Past: COMPLETED, NO_SHOW, EXPIRED, or CONFIRMED where endDate < todayLagos
 */
export function isUpcomingOrActiveBooking(
  status: BookingStatus,
  endDate: string,
  todayLagos: string
): boolean {
  if (status === 'PENDING_PAYMENT' || status === 'NEEDS_ATTENTION') {
    return true;
  }
  if (status === 'CONFIRMED') {
    return endDate >= todayLagos;
  }
  return false;
}

export function serializeBookingItem(
  row: SelectedBookingRow,
  todayLagos: string,
  nowMs: number
): CustomerBookingDetail {
  const startDate = toLagosDateString(row.startDate);
  const endDate = toLagosDateString(row.endDate);
  const serviceType = row.serviceType as ServiceType;
  const groomingPackage = (row.groomingPackage as GroomingPackage | null) ?? null;
  const holdMs = row.holdExpiresAt ? row.holdExpiresAt.getTime() : null;
  const isHoldActive =
    row.status === 'PENDING_PAYMENT' && holdMs !== null && holdMs > nowMs;
  const canRetryPayment = isHoldActive;
  const statusMeta = getBookingStatusMeta(row.status);

  const payments = (row.payments ?? []).map(serializeSafePayment);
  const latestPayment = selectLatestRelevantPayment(payments);

  return {
    id: row.id,
    reference: row.reference,
    serviceType,
    serviceLabel: formatServiceLabel({ serviceType, groomingPackage }),
    groomingPackage,
    slotCode: row.slotCode,
    scheduleText: formatScheduleText({
      serviceType,
      startDate,
      endDate,
      quantity: row.quantity,
      slotCode: row.slotCode,
    }),
    startDate,
    endDate,
    quantity: row.quantity,
    petNameSnapshot: row.petNameSnapshot,
    petSpeciesSnapshot: row.petSpeciesSnapshot as Species,
    petWeightKgSnapshot:
      row.petWeightKgSnapshot !== null && row.petWeightKgSnapshot !== undefined
        ? Number(row.petWeightKgSnapshot)
        : null,
    sizeTierSnapshot: (row.sizeTierSnapshot as SizeTier | null) ?? null,
    unitPriceKobo: row.unitPriceKobo,
    formattedUnitPrice: formatNaira(row.unitPriceKobo),
    totalKobo: row.totalKobo,
    formattedTotal: formatNaira(row.totalKobo),
    currency: row.currency,
    status: row.status,
    statusLabel: statusMeta.label,
    statusDescription: statusMeta.description,
    isUpcoming: isUpcomingOrActiveBooking(row.status, endDate, todayLagos),
    holdExpiresAt: row.holdExpiresAt ? row.holdExpiresAt.toISOString() : null,
    isHoldActive,
    canRetryPayment,
    confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    paymentAttemptsCount: payments.length,
    latestPayment,
    payments,
  };
}

export async function getCustomerBookingsList(
  customerId: string,
  options: {
    scope?: BookingScope;
    status?: BookingStatus | null;
    page?: number;
    limit?: number;
  } = {}
): Promise<CustomerBookingsListResult> {
  const scope = options.scope ?? 'all';
  const statusFilter = options.status ?? null;
  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));

  const rows = await prisma.booking.findMany({
    where: {
      customerId,
    },
    select: SAFE_BOOKING_SELECT,
  });

  const todayLagos = getTodayLagosString();
  const nowMs = Date.now();

  const allItems = rows.map((row) => serializeBookingItem(row, todayLagos, nowMs));

  const upcomingAll = allItems
    .filter((b) => b.isUpcoming)
    .sort((a, b) => {
      if (a.startDate !== b.startDate) return a.startDate.localeCompare(b.startDate);
      return b.createdAt.localeCompare(a.createdAt);
    });

  const pastAll = allItems
    .filter((b) => !b.isUpcoming)
    .sort((a, b) => {
      if (a.startDate !== b.startDate) return b.startDate.localeCompare(a.startDate);
      return b.createdAt.localeCompare(a.createdAt);
    });

  const scoped =
    scope === 'upcoming'
      ? upcomingAll
      : scope === 'past'
      ? pastAll
      : [...upcomingAll, ...pastAll];

  const filtered = statusFilter
    ? scoped.filter((b) => b.status === statusFilter)
    : scoped;

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * limit;
  const paged = filtered.slice(startIndex, startIndex + limit).map(
    ({ payments: _omitPayments, ...summary }) => summary
  );

  return {
    todayLagos,
    totalAllCount: allItems.length,
    upcomingCount: upcomingAll.length,
    pastCount: pastAll.length,
    bookings: paged,
    pagination: {
      page: safePage,
      limit,
      totalCount,
      totalPages,
    },
  };
}

export async function getCustomerBookingDetail(
  customerId: string,
  idOrRef: string
): Promise<CustomerBookingDetail | null> {
  const row = await prisma.booking.findFirst({
    where: {
      customerId,
      OR: [{ id: idOrRef }, { reference: idOrRef }],
    },
    select: SAFE_BOOKING_SELECT,
  });

  if (!row) {
    return null;
  }

  return serializeBookingItem(row, getTodayLagosString(), Date.now());
}

export async function getCustomerPaymentHistory(
  customerId: string,
  options: {
    status?: PaymentStatus | null;
    page?: number;
    limit?: number;
  } = {}
): Promise<CustomerPaymentHistoryResult> {
  const statusFilter = options.status ?? null;
  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));

  const where: Prisma.PaymentWhereInput = {
    booking: {
      customerId,
    },
    ...(statusFilter ? { status: statusFilter } : {}),
  };

  const [totalCount, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      orderBy: [{ initiatedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        ...SAFE_PAYMENT_SELECT,
        booking: {
          select: {
            id: true,
            reference: true,
            serviceType: true,
            groomingPackage: true,
            slotCode: true,
            startDate: true,
            endDate: true,
            quantity: true,
            petNameSnapshot: true,
            status: true,
          },
        },
      },
    }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalCount / limit));

  const payments: CustomerPaymentHistoryItem[] = rows.map((row) => {
    const serialized = serializeSafePayment(row);
    const startDate = toLagosDateString(row.booking.startDate);
    const endDate = toLagosDateString(row.booking.endDate);
    const serviceType = row.booking.serviceType as ServiceType;
    const groomingPackage = (row.booking.groomingPackage as GroomingPackage | null) ?? null;
    const bookingStatusMeta = getBookingStatusMeta(row.booking.status);

    return {
      ...serialized,
      bookingId: row.booking.id,
      bookingReference: row.booking.reference,
      serviceType,
      serviceLabel: formatServiceLabel({ serviceType, groomingPackage }),
      petNameSnapshot: row.booking.petNameSnapshot,
      startDate,
      endDate,
      scheduleText: formatScheduleText({
        serviceType,
        startDate,
        endDate,
        quantity: row.booking.quantity,
        slotCode: row.booking.slotCode,
      }),
      bookingStatus: row.booking.status,
      bookingStatusLabel: bookingStatusMeta.label,
    };
  });

  return {
    payments,
    pagination: {
      page,
      limit,
      totalCount,
      totalPages,
    },
  };
}
