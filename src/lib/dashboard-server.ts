import prisma from '@/lib/prisma';
import { getTodayLagosString } from '@/lib/dates';
import {
  calculateDogSizeTier,
  formatNaira,
  SizeTier,
  Species,
  ServiceType,
  GroomingPackage,
} from '@/lib/pricing';
import { selectLatestRelevantPayment } from '@/lib/payments';

export interface CustomerProfileSummary {
  id: string;
  customerId: string | null;
  name: string | null;
  email: string;
  phone: string | null;
  createdAt: string;
}

export interface CustomerPetSummary {
  id: string;
  name: string;
  species: Species;
  breed: string | null;
  weightKg: number | null;
  sizeTier: SizeTier | null;
  careNotes: string | null;
  missingDogWeightForGrooming: boolean;
}

export interface CustomerBookingPaymentSummary {
  id: string;
  reference: string;
  amountKobo: number;
  formattedAmount: string;
  status: string;
  channel: string | null;
  initiatedAt: string;
  paidAt: string | null;
}

export interface CustomerBookingSummary {
  id: string;
  reference: string;
  serviceType: ServiceType;
  groomingPackage: GroomingPackage | null;
  slotCode: string | null;
  startDate: string;
  endDate: string;
  quantity: number;
  petNameSnapshot: string;
  petSpeciesSnapshot: Species;
  petWeightKgSnapshot: number | null;
  sizeTierSnapshot: SizeTier | null;
  unitPriceKobo: number;
  totalKobo: number;
  formattedTotal: string;
  currency: string;
  status: string;
  holdExpiresAt: string | null;
  isHoldActive: boolean;
  confirmedAt: string | null;
  rescheduleCount: number;
  latestPayment: CustomerBookingPaymentSummary | null;
}

export interface CustomerDashboardOverview {
  todayLagos: string;
  profile: CustomerProfileSummary;
  petsCount: number;
  pets: CustomerPetSummary[];
  totalBookingsCount: number;
  upcomingConfirmedBookings: CustomerBookingSummary[];
  pendingPaymentBookings: CustomerBookingSummary[];
  needsAttentionBookings: CustomerBookingSummary[];
}

function toDateString(d: Date): string {
  return d.toISOString().split('T')[0];
}

/**
 * Loads the authenticated customer's dashboard overview strictly scoped to `userId`.
 * Queries only safe customer-owned User, active Pet, Booking, and Payment summary fields.
 * Never exposes password hashes, session tokens, auth tokens, email outbox, or Paystack verifySummary.
 */
export async function getCustomerDashboardOverview(
  userId: string
): Promise<CustomerDashboardOverview | null> {
  const user = await prisma.user.findFirst({
    where: {
      id: userId,
      role: 'CUSTOMER',
      isActive: true,
      deletionRequestedAt: null,
      anonymizedAt: null,
    },
    select: {
      id: true,
      customerId: true,
      name: true,
      email: true,
      phone: true,
      createdAt: true,
    },
  });

  if (!user) {
    return null;
  }

  const [petRows, bookingRows] = await Promise.all([
    prisma.pet.findMany({
      where: {
        ownerId: user.id,
        archivedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        species: true,
        breed: true,
        weightKg: true,
        careNotes: true,
      },
    }),
    prisma.booking.findMany({
      where: {
        customerId: user.id,
      },
      orderBy: [{ startDate: 'asc' }, { createdAt: 'desc' }],
      select: {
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
        rescheduleCount: true,
        createdAt: true,
        payments: {
          orderBy: { initiatedAt: 'desc' },
          take: 5,
          select: {
            id: true,
            reference: true,
            amountKobo: true,
            status: true,
            channel: true,
            initiatedAt: true,
            paidAt: true,
          },
        },
      },
    }),
  ]);

  const todayLagos = getTodayLagosString();
  const nowMs = Date.now();

  const pets: CustomerPetSummary[] = petRows.map((p) => {
    const numericWeight = p.weightKg !== null ? Number(p.weightKg) : null;
    const sizeTier = p.species === 'DOG' ? calculateDogSizeTier(numericWeight) : null;
    return {
      id: p.id,
      name: p.name,
      species: p.species as Species,
      breed: p.breed,
      weightKg: numericWeight,
      sizeTier,
      careNotes: p.careNotes,
      missingDogWeightForGrooming: p.species === 'DOG' && sizeTier === null,
    };
  });

  const serializedBookings: CustomerBookingSummary[] = bookingRows.map((b) => {
    const startDate = toDateString(b.startDate);
    const endDate = toDateString(b.endDate);
    const holdMs = b.holdExpiresAt ? b.holdExpiresAt.getTime() : null;
    const isHoldActive =
      b.status === 'PENDING_PAYMENT' && holdMs !== null && holdMs > nowMs;

    const latestRaw = selectLatestRelevantPayment(b.payments);
    const latestPayment: CustomerBookingPaymentSummary | null = latestRaw
      ? {
          id: latestRaw.id,
          reference: latestRaw.reference,
          amountKobo: latestRaw.amountKobo,
          formattedAmount: formatNaira(latestRaw.amountKobo),
          status: latestRaw.status,
          channel: latestRaw.channel,
          initiatedAt: latestRaw.initiatedAt.toISOString(),
          paidAt: latestRaw.paidAt ? latestRaw.paidAt.toISOString() : null,
        }
      : null;

    return {
      id: b.id,
      reference: b.reference,
      serviceType: b.serviceType as ServiceType,
      groomingPackage: (b.groomingPackage as GroomingPackage | null) ?? null,
      slotCode: b.slotCode,
      startDate,
      endDate,
      quantity: b.quantity,
      petNameSnapshot: b.petNameSnapshot,
      petSpeciesSnapshot: b.petSpeciesSnapshot as Species,
      petWeightKgSnapshot:
        b.petWeightKgSnapshot !== null ? Number(b.petWeightKgSnapshot) : null,
      sizeTierSnapshot: (b.sizeTierSnapshot as SizeTier | null) ?? null,
      unitPriceKobo: b.unitPriceKobo,
      totalKobo: b.totalKobo,
      formattedTotal: formatNaira(b.totalKobo),
      currency: b.currency,
      status: b.status,
      holdExpiresAt: b.holdExpiresAt ? b.holdExpiresAt.toISOString() : null,
      isHoldActive,
      confirmedAt: b.confirmedAt ? b.confirmedAt.toISOString() : null,
      rescheduleCount: b.rescheduleCount,
      latestPayment,
    };
  });

  // Confirmed bookings whose end date is today or later in Africa/Lagos (already ordered startDate ASC)
  const upcomingConfirmedBookings = serializedBookings.filter(
    (b) => b.status === 'CONFIRMED' && b.endDate >= todayLagos
  );

  // Pending payment & needs-attention sorted newest-first
  const pendingPaymentBookings = serializedBookings
    .filter((b) => b.status === 'PENDING_PAYMENT')
    .reverse();

  const needsAttentionBookings = serializedBookings
    .filter((b) => b.status === 'NEEDS_ATTENTION')
    .reverse();

  return {
    todayLagos,
    profile: {
      id: user.id,
      customerId: user.customerId,
      name: user.name,
      email: user.email,
      phone: user.phone,
      createdAt: user.createdAt.toISOString(),
    },
    petsCount: pets.length,
    pets,
    totalBookingsCount: serializedBookings.length,
    upcomingConfirmedBookings,
    pendingPaymentBookings,
    needsAttentionBookings,
  };
}
