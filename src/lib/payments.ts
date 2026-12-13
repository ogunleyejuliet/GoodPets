import crypto from 'node:crypto';
import prisma from '@/lib/prisma';
import { isUserAccountLocked } from '@/lib/auth';
import {
  initializePaystackTransaction,
  verifyPaystackTransaction,
  PaystackVerifyData,
} from '@/lib/paystack';
import { releaseExpiredHolds } from '@/lib/capacity';
import {
  normalisePaymentGatewayResponse,
  toMinimalPaymentVerification,
} from '@/lib/payment-data';

/**
 * Good Pets - Payments Domain Service
 *
 * Implements end-to-end payment lifecycle for Paystack integration:
 * - Payment initialization with capacity-hold enforcement (FR-014, BR-017, BR-044)
 * - Atomic payment verification & booking confirmation (FR-015, FR-016, BR-015, BR-016)
 * - Safe exception handling for late payments after hold expiry (FR-019, BR-018)
 * - Idempotent event processing & webhook handling
 */

export interface InitializePaymentInput {
  bookingReference: string;
  user: {
    id: string;
    email: string;
  };
  channel?: 'card' | 'bank_transfer';
  callbackUrl?: string;
}

export interface ConfirmPaymentResult {
  success: boolean;
  status:
    | 'CONFIRMED'
    | 'NEEDS_ATTENTION'
    | 'ALREADY_PROCESSED'
    | 'DUPLICATE_SUCCESS'
    | 'FAILED';
  booking?: any;
  payment?: any;
  error?: string;
}

/**
 * Selects the current relevant payment attempt from a booking's payments
 * (assumed ordered newest-first by `initiatedAt`).
 */
export function selectLatestRelevantPayment<T extends { status: string }>(
  payments: T[]
): T | null {
  if (!payments || payments.length === 0) return null;
  return (
    payments.find((p) => p.status === 'SUCCEEDED') ??
    payments.find((p) => p.status === 'INITIATED') ??
    payments[0] ??
    null
  );
}

/**
 * Generates a unique, traceable payment reference.
 * Format: PAY-GP-{bookingRef}-{hex8}
 */
export function generatePaymentReference(bookingReference: string): string {
  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `PAY-${bookingReference}-${randomSuffix}`;
}

/**
 * Initializes a payment attempt for a booking awaiting payment.
 * PRD FR-014, BR-017, BR-044.
 */
export async function initializeBookingPayment(
  input: InitializePaymentInput
): Promise<{ authorizationUrl: string; accessCode: string; reference: string }> {
  const { bookingReference, user, channel = 'card', callbackUrl } = input;

  // 1. Fetch booking with customer relationship
  const booking = await prisma.booking.findUnique({
    where: { reference: bookingReference },
    include: {
      payments: {
        orderBy: { initiatedAt: 'desc' },
      },
    },
  });

  if (!booking) {
    const error: any = new Error('Booking not found');
    error.statusCode = 404;
    throw error;
  }

  // 2. Strict ownership check (PRD BR-032)
  if (booking.customerId !== user.id) {
    const error: any = new Error('Booking not found');
    error.statusCode = 404;
    throw error;
  }

  // 2b. Prevent payment initialization for locked, pending-deletion, or anonymized customer accounts
  const userQuery = {
    where: { id: user.id },
    select: {
      id: true,
      role: true,
      isActive: true,
      deletionRequestedAt: true,
      anonymizedAt: true,
    },
  };
  const customerAccount =
    typeof (prisma as any)?.user?.findUnique === 'function'
      ? await prisma.user.findUnique(userQuery)
      : typeof (prisma as any)?.user?.findFirst === 'function'
      ? await prisma.user.findFirst(userQuery)
      : null;

  if (customerAccount && (customerAccount.role !== 'CUSTOMER' || isUserAccountLocked(customerAccount))) {
    const error: any = new Error(
      'Account is deactivated or scheduled for deletion and cannot initiate payments.'
    );
    error.statusCode = 403;
    error.code = 'ACCOUNT_LOCKED';
    throw error;
  }

  // 3. Confirm status is PENDING_PAYMENT
  if (booking.status !== 'PENDING_PAYMENT') {
    const error: any = new Error(
      `Booking is in ${booking.status} status and cannot be paid.`
    );
    error.statusCode = 400;
    throw error;
  }

  // 4. Confirm capacity hold has not expired
  const now = new Date();
  if (booking.holdExpiresAt && booking.holdExpiresAt < now) {
    // Release expired hold asynchronously to free up units
    releaseExpiredHolds().catch((err) =>
      console.error('Error releasing expired hold on init:', err)
    );

    const error: any = new Error(
      'The 10-minute capacity hold for this booking has expired. Please select new dates.'
    );
    error.statusCode = 400;
    error.code = 'HOLD_EXPIRED';
    throw error;
  }

  // 5. Handle open INITIATED payments & prevent duplicate initialization (PRD FR-014 & BR-044)
  const openPayment = booking.payments.find((p) => p.status === 'INITIATED') ?? null;
  if (openPayment) {
    // In one atomic transaction:
    // Verify if openPayment was already paid with Paystack
    try {
      const verifyRes = await verifyPaystackTransaction(openPayment.reference);
      if (verifyRes.data.status === 'success') {
        // Payment succeeded; confirm the booking and stop
        await confirmBookingPayment(openPayment.reference, {
          verifiedData: verifyRes.data,
        });
        const error: any = new Error(
          'This booking has already been paid and confirmed.'
        );
        error.statusCode = 400;
        throw error;
      }
    } catch {
      // If verification fails or payment was not completed, mark open payment ABANDONED
      await prisma.payment.update({
        where: { id: openPayment.id },
        data: {
          status: 'ABANDONED',
          gatewayResponse: 'Abandoned for new payment attempt',
          accessCode: null,
        },
      });
    }
  }

  // 6. Generate fresh unique payment reference
  const paymentReference = generatePaymentReference(booking.reference);

  // 7. Initialize transaction with Paystack (never passing client amount; using booking.totalKobo)
  const paystackChannels = channel === 'bank_transfer' ? (['bank_transfer'] as const) : (['card'] as const);

  const paystackData = await initializePaystackTransaction({
    email: user.email,
    amountKobo: booking.totalKobo,
    reference: paymentReference,
    callbackUrl,
    channels: [...paystackChannels],
    metadata: {
      bookingId: booking.id,
      bookingReference: booking.reference,
      customerId: user.id,
      channel,
    },
  });

  // 8. Persist new Payment record in database (status INITIATED)
  await prisma.payment.create({
    data: {
      bookingId: booking.id,
      reference: paymentReference,
      amountKobo: booking.totalKobo,
      currency: 'NGN',
      status: 'INITIATED',
      channel,
      initiatedAt: new Date(),
    },
  });

  return {
    authorizationUrl: paystackData.authorization_url,
    accessCode: paystackData.access_code,
    reference: paymentReference,
  };
}

/**
 * Confirms a booking after verified payment.
 * Shared atomic confirmation function used by:
 * - Return page / status polling endpoint (FR-015)
 * - Paystack webhook handler (FR-016)
 * - Reconciliation job (FR-018)
 *
 * Implements PRD FR-015, FR-016, FR-019, BR-015, BR-016, BR-018.
 */
export async function confirmBookingPayment(
  paymentReference: string,
  options?: { verifiedData?: PaystackVerifyData }
): Promise<ConfirmPaymentResult> {
  // 1. Fetch verified data from Paystack if not already supplied
  let verifiedData: PaystackVerifyData;
  if (options?.verifiedData) {
    verifiedData = options.verifiedData;
  } else {
    const res = await verifyPaystackTransaction(paymentReference);
    verifiedData = res.data;
  }

  // 2. Locate payment record in database
  const payment = await prisma.payment.findUnique({
    where: { reference: paymentReference },
    include: {
      booking: {
        include: {
          units: {
            include: { capacityUnit: true },
          },
        },
      },
    },
  });

  if (!payment) {
    console.warn(`Payment record with reference ${paymentReference} not found`);
    return {
      success: false,
      status: 'FAILED',
      error: `Payment record ${paymentReference} not found.`,
    };
  }

  // If this payment was already processed (SUCCEEDED or DUPLICATE_SUCCESS), return immediately (idempotent)
  if (payment.status === 'SUCCEEDED' || payment.status === 'DUPLICATE_SUCCESS') {
    return {
      success: true,
      status: 'ALREADY_PROCESSED',
      booking: payment.booking,
      payment,
    };
  }

  const booking = payment.booking;

  // 3. Verify gateway status, currency, and amount (PRD BR-015)
  if (verifiedData.status !== 'success') {
    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: verifiedData.status === 'abandoned' ? 'ABANDONED' : 'FAILED',
        gatewayResponse:
          normalisePaymentGatewayResponse(verifiedData.status) ||
          'Payment not successful',
        verifySummary: toMinimalPaymentVerification(verifiedData) as any,
        accessCode: null,
      },
    });

    return {
      success: false,
      status: 'FAILED',
      booking,
      payment,
      error: `Payment status is ${verifiedData.status}.`,
    };
  }

  if (verifiedData.currency !== 'NGN') {
    console.error(
      `Currency mismatch for payment ${paymentReference}: expected NGN, got ${verifiedData.currency}`
    );
    return {
      success: false,
      status: 'FAILED',
      booking,
      payment,
      error: 'Currency mismatch: only NGN transactions are accepted.',
    };
  }

  if (verifiedData.amount !== booking.totalKobo) {
    console.error(
      `Amount mismatch for payment ${paymentReference}: expected ${booking.totalKobo}, got ${verifiedData.amount}`
    );
    return {
      success: false,
      status: 'FAILED',
      booking,
      payment,
      error: 'Amount mismatch: payment does not match booking total.',
    };
  }

  // 4. Atomic Booking Confirmation & Status Synchronization
  return await prisma.$transaction(async (tx) => {
    // Acquire row lock on Booking before reading status so concurrent expiry or account-deletion
    // transactions serialize cleanly and cannot cause a stale PENDING_PAYMENT -> CONFIRMED overwrite.
    if (typeof (tx as any)?.$queryRaw === 'function') {
      await (tx as any).$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${booking.id} FOR UPDATE`;
    }

    const bookingInclude = {
      units: { include: { capacityUnit: true } },
    };

    const recordSucceededPayment = async (
      status: 'SUCCEEDED' | 'DUPLICATE_SUCCESS'
    ) => {
      return await tx.payment.update({
        where: { id: payment.id },
        data: {
          status,
          paidAt: verifiedData.paid_at ? new Date(verifiedData.paid_at) : new Date(),
          verifiedAt: new Date(),
          channel: verifiedData.channel,
          paystackTransactionId: String(verifiedData.id),
          gatewayResponse:
            normalisePaymentGatewayResponse(verifiedData.status) ||
            verifiedData.gateway_response,
          verifySummary: toMinimalPaymentVerification(verifiedData) as any,
          accessCode: null,
        },
      });
    };

    const resolvePostPendingBooking = async (
      currentBooking: any
    ): Promise<ConfirmPaymentResult> => {
      // Edge Case B: Booking is already CONFIRMED, NEEDS_ATTENTION, COMPLETED, or NO_SHOW
      // (e.g., duplicate webhook or second payment after booking left PENDING_PAYMENT)
      if (
        currentBooking.status === 'CONFIRMED' ||
        currentBooking.status === 'NEEDS_ATTENTION' ||
        currentBooking.status === 'COMPLETED' ||
        currentBooking.status === 'NO_SHOW'
      ) {
        if (
          currentBooking.status === 'CONFIRMED' ||
          currentBooking.status === 'COMPLETED' ||
          currentBooking.status === 'NO_SHOW'
        ) {
          const updatedPayment = await recordSucceededPayment('DUPLICATE_SUCCESS');
          return {
            success: true,
            status: 'DUPLICATE_SUCCESS',
            booking: currentBooking,
            payment: updatedPayment,
          };
        }

        const existingSucceeded =
          typeof (tx as any)?.payment?.findFirst === 'function'
            ? await (tx as any).payment.findFirst({
                where: { bookingId: currentBooking.id, status: 'SUCCEEDED' },
                select: { id: true },
              })
            : null;

        const targetPaymentStatus: 'DUPLICATE_SUCCESS' | 'SUCCEEDED' = existingSucceeded
          ? 'DUPLICATE_SUCCESS'
          : 'SUCCEEDED';
        const updatedPayment = await recordSucceededPayment(targetPaymentStatus);

        return {
          success: true,
          status: targetPaymentStatus === 'DUPLICATE_SUCCESS' ? 'DUPLICATE_SUCCESS' : 'NEEDS_ATTENTION',
          booking: currentBooking,
          payment: updatedPayment,
        };
      }

      // Edge Case A: Booking is EXPIRED (customer completed payment after hold expired,
      // or hold was released upon account deletion request)
      // PRD BR-018: "A verified payment for an EXPIRED booking triggers one attempt to re-reserve the same units.
      // Success confirms the booking. Failure sets NEEDS_ATTENTION."
      if (currentBooking.status === 'EXPIRED') {
        const ownerQuery = {
          where: { id: currentBooking.customerId },
          select: {
            id: true,
            isActive: true,
            deletionRequestedAt: true,
            anonymizedAt: true,
          },
        };
        const bookingOwner =
          typeof (tx as any)?.user?.findUnique === 'function'
            ? await (tx as any).user.findUnique(ownerQuery)
            : typeof (tx as any)?.user?.findFirst === 'function'
            ? await (tx as any).user.findFirst(ownerQuery)
            : null;
        const isOwnerLocked = bookingOwner ? isUserAccountLocked(bookingOwner) : false;

        if (isOwnerLocked) {
          // Account is already locked/pending deletion: preserve captured payment ledger
          // without re-allocating live capacity to a deactivated account.
          const updatedBooking = await tx.booking.update({
            where: { id: currentBooking.id },
            data: { status: 'NEEDS_ATTENTION' },
          });

          const updatedPayment = await recordSucceededPayment('SUCCEEDED');

          return {
            success: true,
            status: 'NEEDS_ATTENTION',
            booking: updatedBooking,
            payment: updatedPayment,
            error: 'Late payment reconciled for an account pending deletion and flagged for manager review.',
          };
        }

        console.warn(
          `Late payment received for EXPIRED booking ${currentBooking.reference}. Attempting to re-reserve units...`
        );

        // Check if all needed capacity units have free capacity (reserved < capacity)
        let canReReserve = true;
        for (const unit of currentBooking.units) {
          const cap = await tx.capacityUnit.findUnique({
            where: { id: unit.capacityUnitId },
          });
          if (!cap || cap.reserved >= cap.capacity) {
            canReReserve = false;
            break;
          }
        }

        if (canReReserve) {
          // Re-reserve capacity
          for (const unit of currentBooking.units) {
            await tx.capacityUnit.update({
              where: { id: unit.capacityUnitId },
              data: { reserved: { increment: 1 } },
            });

            await tx.bookingUnit.update({
              where: { id: unit.id },
              data: { releasedAt: null },
            });
          }

          // Confirm booking
          const updatedBooking = await tx.booking.update({
            where: { id: currentBooking.id },
            data: {
              status: 'CONFIRMED',
              confirmedAt: new Date(),
            },
          });

          const updatedPayment = await recordSucceededPayment('SUCCEEDED');

          return {
            success: true,
            status: 'CONFIRMED',
            booking: updatedBooking,
            payment: updatedPayment,
          };
        }

        // Cannot re-reserve: set status to NEEDS_ATTENTION for manager action
        const updatedBooking = await tx.booking.update({
          where: { id: currentBooking.id },
          data: {
            status: 'NEEDS_ATTENTION',
          },
        });

        const updatedPayment = await recordSucceededPayment('SUCCEEDED');

        return {
          success: true,
          status: 'NEEDS_ATTENTION',
          booking: updatedBooking,
          payment: updatedPayment,
          error:
            'We received your payment but could not secure your dates. The front desk will contact you.',
        };
      }

      throw new Error(
        `Unhandled booking status transition from ${currentBooking.status}`
      );
    };

    // Re-read current booking state inside transaction
    const currentBooking = await tx.booking.findUnique({
      where: { id: booking.id },
      include: bookingInclude,
    });

    if (!currentBooking) {
      throw new Error(`Booking ${booking.id} missing during confirmation`);
    }

    // Standard Case: PENDING_PAYMENT booking — enforce conditional status transition (CAS)
    if (currentBooking.status === 'PENDING_PAYMENT') {
      const confirmedAt = new Date();
      let updatedBooking: any = null;

      if (typeof (tx as any)?.booking?.updateMany === 'function') {
        const claimBooking = await (tx as any).booking.updateMany({
          where: {
            id: currentBooking.id,
            status: 'PENDING_PAYMENT',
          },
          data: {
            status: 'CONFIRMED',
            confirmedAt,
          },
        });

        if (claimBooking.count === 0) {
          // Concurrent expiry/deletion updated Booking.status before confirmation claimed it.
          // Re-read authoritative state and route safely without overwriting EXPIRED back to CONFIRMED.
          const latestBooking = await tx.booking.findUnique({
            where: { id: booking.id },
            include: bookingInclude,
          });
          if (!latestBooking) {
            throw new Error(`Booking ${booking.id} missing during confirmation`);
          }
          if (latestBooking.status === 'PENDING_PAYMENT') {
            throw new Error(`Unable to confirm booking ${booking.id}: conditional update failed.`);
          }
          return await resolvePostPendingBooking(latestBooking);
        }

        updatedBooking = await tx.booking.findUnique({
          where: { id: currentBooking.id },
          include: bookingInclude,
        });
      } else {
        updatedBooking = await tx.booking.update({
          where: { id: currentBooking.id },
          data: {
            status: 'CONFIRMED',
            confirmedAt,
          },
        });
      }

      const updatedPayment = await recordSucceededPayment('SUCCEEDED');

      return {
        success: true,
        status: 'CONFIRMED',
        booking: updatedBooking,
        payment: updatedPayment,
      };
    }

    return await resolvePostPendingBooking(currentBooking);
  });
}

