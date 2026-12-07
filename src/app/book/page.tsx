'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  validateRequired,
  validateFullName,
  validateEmail,
  validatePassword,
  validateConfirmPassword,
  validateCustomerId,
  isCustomerIdValid,
  isFullNameValid,
  isEmailValid,
  isPasswordValid,
  isConfirmPasswordValid,
  EMAIL_REGEX,
} from '@/lib/auth-validation';
import {
  calculatePriceFromItems,
  formatNaira,
  calculateDogSizeTier,
  getCatalogPriceAmountKobo,
  getLowestGroomingPriceKobo,
  PriceItemRecord,
  PricingError,
  ServiceConfigRecord,
  ServiceType as ApiServiceType,
  GroomingPackage as ApiGroomingPackage,
} from '@/lib/pricing';
import {
  GROOMING_SLOTS,
  getEarliestServiceDateLagos,
  addDaysToDateString,
  countDaycareDays,
  countBoardingNights,
} from '@/lib/dates';
import {
  MIN_PET_WEIGHT_KG,
  MAX_PET_WEIGHT_KG,
  parseOptionalPetWeight,
} from '@/lib/validations/pet';
import { isValidNigerianPhone } from '@/lib/validations/profile';

// Service types supported by Good Pets
type ServiceType = 'grooming' | 'daycare' | 'boarding';
type Species = 'dog' | 'cat';
type DogSize = 'small' | 'medium' | 'large';
type GroomingPackage = 'basic' | 'full' | 'premium';

interface BookingContext {
  service: ServiceType | null;
  species: Species;
  dogSize: DogSize;
  groomingPackage: GroomingPackage;
  calculatedPrice: number;
  step?: number;
  selectedPet?: string;
  groomingDate?: string;
  groomingSlot?: string;
  daycareMode?: 'single' | 'range';
  daycareStartDate?: string;
  daycareEndDate?: string;
  boardingCheckIn?: string;
  boardingCheckOut?: string;
}

interface UserProfile {
  id?: string;
  customerId?: string | null;
  name: string;
  email: string;
  phone?: string | null;
  role?: string;
}

interface SavedPet {
  id: string;
  ownerId: string;
  name: string;
  species: 'DOG' | 'CAT';
  breed: string | null;
  weightKg: number | null;
  careNotes: string | null;
  createdAt: string;
}

const STORAGE_KEY = 'goodpets_booking_context';
const AUTH_STORAGE_KEY = 'goodpets_customer_session';

function CautionIcon({ className = 'w-4 h-4 text-error shrink-0' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function EyeIcon({ className = 'w-5 h-5 text-on-surface-variant' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon({ className = 'w-5 h-5 text-on-surface-variant' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" y1="2" x2="22" y2="22" />
    </svg>
  );
}

export default function BookingPage() {
  // Step in the flow:
  // 1 = Choose a Service
  // 2 = Service-Specific Options
  // 3 = Authentication Gate
  // 4 = Resume Booking / Pet Selection (Step 5 of prompt)
  const [step, setStep] = useState<number>(1);

  // Booking state
  const [service, setService] = useState<ServiceType | null>(null);
  const [species, setSpecies] = useState<Species>('dog');
  const [dogSize, setDogSize] = useState<DogSize>('small');
  const [groomingPackage, setGroomingPackage] = useState<GroomingPackage>('basic');

  // Authentication state
  const [user, setUser] = useState<UserProfile | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState<boolean>(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const activeUserIdRef = useRef<string | null>(null);
  const stepRef = useRef<number>(1);
  const authCheckSeqRef = useRef<number>(0);
  const petFetchSeqRef = useRef<number>(0);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [authLoading, setAuthLoading] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccessMsg, setAuthSuccessMsg] = useState<string | null>(null);
  const [bookSignUpVerificationPending, setBookSignUpVerificationPending] = useState(false);
  const [bookSignUpRegisteredEmail, setBookSignUpRegisteredEmail] = useState('');

  // Sign In Form fields
  const [signInEmail, setSignInEmail] = useState('');
  const [signInCustomerId, setSignInCustomerId] = useState('');
  const [signInPassword, setSignInPassword] = useState('');
  const [showSignInPassword, setShowSignInPassword] = useState(false);
  const [signInErrors, setSignInErrors] = useState<{ email?: string; customerId?: string; password?: string }>({});

  // Sign Up Form fields
  const [signUpName, setSignUpName] = useState('');
  const [signUpEmail, setSignUpEmail] = useState('');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [signUpConfirmPassword, setSignUpConfirmPassword] = useState('');
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);
  const [showSignUpConfirmPassword, setShowSignUpConfirmPassword] = useState(false);
  const [signUpAgreeToTerms, setSignUpAgreeToTerms] = useState(false);
  const [showSignUpPasswordHint, setShowSignUpPasswordHint] = useState(false);
  const [signUpErrors, setSignUpErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
    terms?: string;
  }>({});

  // Pet selection and persistence state
  const [pets, setPets] = useState<SavedPet[]>([]);
  const [loadingPets, setLoadingPets] = useState(false);
  const [petsError, setPetsError] = useState<string | null>(null);
  const [selectedPet, setSelectedPet] = useState<string>('');
  const [showAddPetForm, setShowAddPetForm] = useState(false);
  const [savingPet, setSavingPet] = useState(false);
  const [savePetError, setSavePetError] = useState<string | null>(null);

  // New pet form fields
  const [newPetName, setNewPetName] = useState('');
  const [newPetSpecies, setNewPetSpecies] = useState<'DOG' | 'CAT'>('DOG');
  const [newPetBreed, setNewPetBreed] = useState('');
  const [newPetWeight, setNewPetWeight] = useState('');
  const [newPetCareNotes, setNewPetCareNotes] = useState('');

  // Database-backed pricing catalog & service configs
  const [pricingItems, setPricingItems] = useState<Record<string, PriceItemRecord>>({});
  const [serviceConfigs, setServiceConfigs] = useState<Partial<Record<ApiServiceType, ServiceConfigRecord>>>({});
  const [loadingPricing, setLoadingPricing] = useState<boolean>(true);
  const [pricingLoadError, setPricingLoadError] = useState<string | null>(null);
  const [packageSyncNotice, setPackageSyncNotice] = useState<string | null>(null);

  // Step 5: Date Selection & Availability state
  const earliestDate = getEarliestServiceDateLagos();
  const [groomingDate, setGroomingDate] = useState<string>(earliestDate);
  const [groomingSlot, setGroomingSlot] = useState<string>('09:00');
  const [groomingSlotsData, setGroomingSlotsData] = useState<
    Array<{
      slotCode: string;
      startTime: string;
      endTime: string;
      label: string;
      durationMinutes: number;
      available: boolean;
      reason?: string;
    }>
  >([]);
  const [loadingGroomingSlots, setLoadingGroomingSlots] = useState<boolean>(false);
  const [groomingError, setGroomingError] = useState<string | null>(null);

  const [daycareMode, setDaycareMode] = useState<'single' | 'range'>('single');
  const [daycareStartDate, setDaycareStartDate] = useState<string>(earliestDate);
  const [daycareEndDate, setDaycareEndDate] = useState<string>(earliestDate);
  const [daycareAvailData, setDaycareAvailData] = useState<{
    available: boolean;
    totalDays: number;
    days: Array<{ date: string; available: boolean; reason?: string }>;
    firstUnavailableDate?: string;
  } | null>(null);
  const [loadingDaycareAvail, setLoadingDaycareAvail] = useState<boolean>(false);
  const [daycareError, setDaycareError] = useState<string | null>(null);

  const [boardingCheckIn, setBoardingCheckIn] = useState<string>(earliestDate);
  const [boardingCheckOut, setBoardingCheckOut] = useState<string>(
    addDaysToDateString(earliestDate, 1)
  );
  const [boardingAvailData, setBoardingAvailData] = useState<{
    available: boolean;
    totalNights: number;
    nights: Array<{ nightDate: string; available: boolean; reason?: string }>;
    firstUnavailableNight?: string;
  } | null>(null);
  const [loadingBoardingAvail, setLoadingBoardingAvail] = useState<boolean>(false);
  const [boardingError, setBoardingError] = useState<string | null>(null);

  // Step 6: Booking Review State
  const [reviewData, setReviewData] = useState<any | null>(null);
  const [loadingReview, setLoadingReview] = useState<boolean>(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  // Step 7: Booking Creation & Capacity Hold (Stage 4) State
  const [bookingIdempotencyKey, setBookingIdempotencyKey] = useState<string>('');
  const [createdBooking, setCreatedBooking] = useState<any | null>(null);
  const [creatingBooking, setCreatingBooking] = useState<boolean>(false);
  const [createBookingError, setCreateBookingError] = useState<string | null>(null);

  // Stage 5: Paystack Payment Integration State
  const [paymentChannel, setPaymentChannel] = useState<'card' | 'bank_transfer'>('card');
  const [initializingPayment, setInitializingPayment] = useState<boolean>(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [confirmedBookingData, setConfirmedBookingData] = useState<any | null>(null);
  const [paymentStatusDetails, setPaymentStatusDetails] = useState<any | null>(null);
  const [verifyingPayment, setVerifyingPayment] = useState<boolean>(false);
  const [holdRemainingSeconds, setHoldRemainingSeconds] = useState<number | null>(null);

  // Clear user-scoped state when switching accounts or losing session validity
  const resetUserScopedBookingState = useCallback(() => {
    petFetchSeqRef.current += 1;
    setPets([]);
    setSelectedPet('');
    setPetsError(null);
    setLoadingPets(false);
    setShowAddPetForm(false);
    setNewPetName('');
    setNewPetBreed('');
    setNewPetWeight('');
    setNewPetCareNotes('');
    setSavePetError(null);
    setReviewData(null);
    setReviewError(null);
    setBookingIdempotencyKey('');
    setCreatedBooking(null);
    setCreateBookingError(null);
    setPaymentError(null);
    setConfirmedBookingData(null);
    setPaymentStatusDetails(null);
    setHoldRemainingSeconds(null);
  }, []);

  // Revalidate server session via GET /api/auth/me with monotonic sequence guard against stale responses
  const revalidateSession = useCallback(async (): Promise<{
    user: UserProfile | null;
    accountChanged: boolean;
    sessionLost: boolean;
  }> => {
    const reqSeq = ++authCheckSeqRef.current;
    const previousUserId = activeUserIdRef.current;

    try {
      const res = await fetch('/api/auth/me', { cache: 'no-store' });
      const data = await res.json();

      // Discard out-of-order responses from older in-flight checks
      if (reqSeq !== authCheckSeqRef.current) {
        return { user: null, accountChanged: false, sessionLost: false };
      }

      if (res.ok && data?.authenticated && data?.user) {
        const authUser: UserProfile = {
          id: data.user.id,
          customerId: data.user.customerId,
          name: data.user.name || data.user.email.split('@')[0],
          email: data.user.email,
          phone: data.user.phone ?? null,
          role: data.user.role,
        };

        const accountChanged =
          previousUserId !== null &&
          authUser.id !== undefined &&
          previousUserId !== authUser.id;

        activeUserIdRef.current = authUser.id ?? null;
        setUser(authUser);
        if (typeof window !== 'undefined') {
          sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authUser));
        }

        if (accountChanged) {
          resetUserScopedBookingState();
          setSignOutError(null);
          setSessionNotice(
            `Active account changed to ${authUser.name}. Your previous pet selection and booking details were cleared—please review your pet and booking details before continuing.`
          );
          if (stepRef.current >= 4) {
            setStep(4);
          }
        } else if (stepRef.current === 3) {
          setStep(4);
        }

        return { user: authUser, accountChanged, sessionLost: false };
      }

      // Session is missing, expired, or invalidated
      const sessionLost = previousUserId !== null;
      activeUserIdRef.current = null;
      setUser(null);
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
      }

      if (sessionLost) {
        resetUserScopedBookingState();
        setSignOutError(null);
        setSessionNotice(
          'Your previous session is no longer active. Please sign in to continue.'
        );
        if (stepRef.current >= 4) {
          setAuthMode('signin');
          setStep(3);
        }
      }

      return { user: null, accountChanged: false, sessionLost };
    } catch {
      return { user: null, accountChanged: false, sessionLost: false };
    }
  }, [resetUserScopedBookingState]);

  // Keep stepRef synchronized with latest step
  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  // Validate selections and advance to Stage 3 Review
  const handleProceedToReview = async () => {
    if (!service || !selectedPet) return;
    setLoadingReview(true);
    setReviewError(null);

    const { user: verifiedUser, accountChanged } = await revalidateSession();
    if (!verifiedUser || accountChanged) {
      setLoadingReview(false);
      return;
    }

    if (!verifiedUser.phone || !isValidNigerianPhone(verifiedUser.phone)) {
      setReviewError(
        'A valid Nigerian phone number is required before booking. Please update your profile first.'
      );
      setLoadingReview(false);
      return;
    }

    const activePet = pets.find((p) => p.id === selectedPet);
    const effectivePackage =
      service === 'grooming' && activePet?.species === 'CAT' && groomingPackage === 'premium'
        ? 'full'
        : groomingPackage;

    const payload = {
      petId: selectedPet,
      serviceType: service.toUpperCase(),
      groomingPackage: effectivePackage.toUpperCase(),
      groomingDate,
      groomingSlot,
      daycareMode,
      daycareStartDate,
      daycareEndDate: daycareMode === 'single' ? daycareStartDate : daycareEndDate,
      boardingCheckIn,
      boardingCheckOut,
    };

    try {
      const res = await fetch('/api/bookings/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (res.ok && data.success && data.review) {
        setReviewData(data.review);
        // Generate or refresh idempotency key for this review session (FR-013)
        const key =
          typeof window !== 'undefined' && window.crypto?.randomUUID
            ? window.crypto.randomUUID()
            : `gp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        setBookingIdempotencyKey(key);
        setStep(6);
        if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      } else {
        setReviewError(data.error || 'Server validation failed. Please check your selections.');
      }
    } catch {
      setReviewError('Unable to connect to the booking review service.');
    } finally {
      setLoadingReview(false);
    }
  };

  // Submit validated review and create booking with atomic capacity hold (Stage 4)
  const handleCreateBooking = async () => {
    if (!service || !selectedPet || !reviewData) return;
    setCreatingBooking(true);
    setCreateBookingError(null);

    const { user: verifiedUser, accountChanged } = await revalidateSession();
    if (!verifiedUser || accountChanged) {
      setCreatingBooking(false);
      return;
    }

    if (!verifiedUser.phone || !isValidNigerianPhone(verifiedUser.phone)) {
      setCreateBookingError(
        'A valid Nigerian phone number is required before creating a booking. Please add your phone number in My Profile.'
      );
      setCreatingBooking(false);
      return;
    }

    const key =
      bookingIdempotencyKey ||
      (typeof window !== 'undefined' && window.crypto?.randomUUID
        ? window.crypto.randomUUID()
        : `gp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`);

    if (!bookingIdempotencyKey) {
      setBookingIdempotencyKey(key);
    }

    const activePet = pets.find((p) => p.id === selectedPet);
    const effectivePackage =
      service === 'grooming' && activePet?.species === 'CAT' && groomingPackage === 'premium'
        ? 'full'
        : groomingPackage;

    const payload = {
      idempotencyKey: key,
      petId: selectedPet,
      serviceType: service.toUpperCase(),
      groomingPackage: effectivePackage.toUpperCase(),
      groomingDate,
      groomingSlot,
      daycareMode,
      daycareStartDate,
      daycareEndDate: daycareMode === 'single' ? daycareStartDate : daycareEndDate,
      boardingCheckIn,
      boardingCheckOut,
    };

    try {
      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (res.ok && data.success && data.booking) {
        setCreatedBooking(data.booking);
        setStep(7);
        if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      } else {
        setCreateBookingError(
          data.error || 'Failed to create booking and reserve capacity. Please try again.'
        );
      }
    } catch {
      setCreateBookingError('Unable to connect to the booking server. Please try again.');
    } finally {
      setCreatingBooking(false);
    }
  };

  // Stage 5: Initialize Paystack Payment Flow
  const handlePayWithPaystack = async () => {
    if (!createdBooking) return;
    setInitializingPayment(true);
    setPaymentError(null);

    const { user: verifiedUser, accountChanged } = await revalidateSession();
    if (!verifiedUser || accountChanged) {
      setInitializingPayment(false);
      return;
    }

    try {
      const callbackUrl =
        typeof window !== 'undefined'
          ? `${window.location.origin}/book?bookingRef=${createdBooking.reference}`
          : undefined;

      const res = await fetch('/api/payments/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingReference: createdBooking.reference,
          channel: paymentChannel,
          callbackUrl,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success && data.authorizationUrl) {
        // Redirect customer to Paystack checkout URL
        window.location.href = data.authorizationUrl;
      } else {
        setPaymentError(data.error || 'Failed to initialize payment with Paystack.');
      }
    } catch {
      setPaymentError('Unable to connect to the payment service. Please try again.');
    } finally {
      setInitializingPayment(false);
    }
  };

  // Hold Countdown Timer Effect (10-minute capacity hold)
  useEffect(() => {
    if (step !== 7 || !createdBooking?.holdExpiresAt || confirmedBookingData) {
      return;
    }

    const updateRemaining = () => {
      const remaining = Math.max(
        0,
        Math.floor((new Date(createdBooking.holdExpiresAt).getTime() - Date.now()) / 1000)
      );
      setHoldRemainingSeconds(remaining);
    };

    updateRemaining();
    const interval = setInterval(updateRemaining, 1000);
    return () => clearInterval(interval);
  }, [step, createdBooking, confirmedBookingData]);

  // Handle Paystack Return / Callback Verification
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const bookingRefParam = params.get('bookingRef');
    const trxrefParam = params.get('trxref') || params.get('reference');

    if (bookingRefParam || trxrefParam) {
      let targetRef = bookingRefParam;
      if (!targetRef && trxrefParam && trxrefParam.startsWith('PAY-')) {
        const parts = trxrefParam.split('-');
        if (parts.length >= 3) {
          targetRef = parts.slice(1, -1).join('-');
        }
      }

      if (targetRef) {
        setVerifyingPayment(true);
        const verifyQuery = trxrefParam
          ? `?verifyReference=${encodeURIComponent(trxrefParam)}`
          : '';
        fetch(`/api/bookings/${targetRef}/status${verifyQuery}`)
          .then((res) => res.json())
          .then((data) => {
            if (data.success && data.booking) {
              setCreatedBooking(data.booking);
              if (data.payment) {
                setPaymentStatusDetails(data.payment);
              }
              if (data.booking.status === 'CONFIRMED') {
                setConfirmedBookingData(data.booking);
              }
              setStep(7);
            }
          })
          .catch((err) => {
            console.error('Error verifying payment on return:', err);
          })
          .finally(() => {
            setVerifyingPayment(false);
          });
      }
    }
  }, []);

  // Restore saved session & booking context from sessionStorage
  useEffect(() => {
    if (typeof window !== 'undefined') {
      // Synchronously restore local auth for immediate rehydration
      const savedAuth = sessionStorage.getItem(AUTH_STORAGE_KEY);
      if (savedAuth) {
        try {
          const parsedAuth = JSON.parse(savedAuth) as UserProfile;
          activeUserIdRef.current = parsedAuth?.id ?? null;
          setUser(parsedAuth);
        } catch {
          // ignore
        }
      }

      // Verify real server session and update/revoke as appropriate
      void revalidateSession();

      // Check URL search params for service preselection
      const params = new URLSearchParams(window.location.search);
      const serviceParam = params.get('service') as ServiceType | null;

      // Check saved booking context
      const savedBooking = sessionStorage.getItem(STORAGE_KEY);
      if (savedBooking) {
        try {
          const parsed = JSON.parse(savedBooking);
          if (parsed.service) {
            setService(parsed.service);
            setSpecies(parsed.species || 'dog');
            setDogSize(parsed.dogSize || 'small');
            setGroomingPackage(parsed.groomingPackage || 'basic');
            if (parsed.selectedPet && typeof parsed.selectedPet === 'string') {
              setSelectedPet(parsed.selectedPet);
            }
            if (parsed.groomingDate) setGroomingDate(parsed.groomingDate);
            if (parsed.groomingSlot) setGroomingSlot(parsed.groomingSlot);
            if (parsed.daycareMode) setDaycareMode(parsed.daycareMode);
            if (parsed.daycareStartDate) setDaycareStartDate(parsed.daycareStartDate);
            if (parsed.daycareEndDate) setDaycareEndDate(parsed.daycareEndDate);
            if (parsed.boardingCheckIn) setBoardingCheckIn(parsed.boardingCheckIn);
            if (parsed.boardingCheckOut) setBoardingCheckOut(parsed.boardingCheckOut);
            if (parsed.step && typeof parsed.step === 'number') {
              if (parsed.step === 3 && savedAuth) {
                setStep(4);
              } else {
                setStep(Math.min(parsed.step, 5));
              }
            } else {
              setStep(2);
            }
          }
        } catch {
          // ignore
        }
      } else if (serviceParam && ['grooming', 'daycare', 'boarding'].includes(serviceParam)) {
        setService(serviceParam);
        setStep(2);
      }
    }
  }, [revalidateSession]);

  // Revalidate active session when tab regains focus, becomes visible, or restores from bfcache
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleSessionSync = () => {
      if (document.visibilityState === 'hidden') return;
      if (activeUserIdRef.current !== null || stepRef.current >= 3) {
        void revalidateSession();
      }
    };

    window.addEventListener('focus', handleSessionSync);
    window.addEventListener('pageshow', handleSessionSync);
    document.addEventListener('visibilitychange', handleSessionSync);

    return () => {
      window.removeEventListener('focus', handleSessionSync);
      window.removeEventListener('pageshow', handleSessionSync);
      document.removeEventListener('visibilitychange', handleSessionSync);
    };
  }, [revalidateSession]);

  // If user becomes authenticated and wizard is on Step 3 (auth gate), advance to Step 4
  useEffect(() => {
    if (user && step === 3) {
      setStep(4);
    }
  }, [user, step]);

  // Load authoritative active PriceItem catalog from /api/pricing on mount
  const fetchPricingCatalog = useCallback(async () => {
    setLoadingPricing(true);
    setPricingLoadError(null);
    try {
      const res = await fetch('/api/pricing', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data?.success && data?.catalog) {
        setPricingItems(data.catalog.items || {});
        setServiceConfigs(data.catalog.serviceConfigs || {});
      } else {
        setPricingItems({});
        setServiceConfigs({});
        setPricingLoadError(data?.error || 'Service pricing could not be loaded from the database.');
      }
    } catch {
      setPricingItems({});
      setServiceConfigs({});
      setPricingLoadError('Unable to reach the pricing service. Booking is temporarily disabled.');
    } finally {
      setLoadingPricing(false);
    }
  }, []);

  useEffect(() => {
    void fetchPricingCatalog();
  }, [fetchPricingCatalog]);

  // Synchronize species, dog size tier, and cat grooming package whenever selected pet changes
  const syncSelectionWithPet = useCallback(
    (pet: SavedPet | undefined) => {
      if (!pet) return;
      if (pet.species === 'CAT') {
        setSpecies('cat');
        setGroomingPackage((prev) => {
          if (service === 'grooming' && prev === 'premium') {
            setPackageSyncNotice(
              `Premium Groom is only available for dogs. Since ${pet.name} is a cat, your package was adjusted to Full Cat Groom.`
            );
            return 'full';
          }
          return prev;
        });
      } else {
        setSpecies('dog');
        setPackageSyncNotice(null);
        const tier = calculateDogSizeTier(pet.weightKg);
        if (tier) {
          setDogSize(tier.toLowerCase() as DogSize);
        }
      }
    },
    [service]
  );

  useEffect(() => {
    if (step >= 4 && selectedPet && pets.length > 0) {
      const activePet = pets.find((p) => p.id === selectedPet);
      syncSelectionWithPet(activePet);
    }
  }, [step, selectedPet, pets, syncSelectionWithPet]);

  // Lookup canonical database price in integer kobo (returns null if unavailable or inactive)
  const getOptionPriceKobo = useCallback(
    (
      targetService: ServiceType | null,
      targetSpecies: Species,
      targetDogSize: DogSize,
      targetPackage: GroomingPackage
    ): number | null => {
      if (!targetService) return null;
      if (targetService === 'daycare') {
        return getCatalogPriceAmountKobo(pricingItems, { serviceType: 'DAYCARE' });
      }
      if (targetService === 'boarding') {
        return getCatalogPriceAmountKobo(pricingItems, { serviceType: 'BOARDING' });
      }
      if (targetService === 'grooming') {
        if (targetSpecies === 'cat') {
          if (targetPackage === 'premium') return null;
          return getCatalogPriceAmountKobo(pricingItems, {
            serviceType: 'GROOMING',
            species: 'CAT',
            groomingPackage: targetPackage.toUpperCase() as ApiGroomingPackage,
            sizeTier: null,
          });
        }
        return getCatalogPriceAmountKobo(pricingItems, {
          serviceType: 'GROOMING',
          species: 'DOG',
          sizeTier: targetDogSize.toUpperCase() as 'SMALL' | 'MEDIUM' | 'LARGE',
          groomingPackage: targetPackage.toUpperCase() as ApiGroomingPackage,
        });
      }
      return null;
    },
    [pricingItems]
  );

  const getPriceKobo = useCallback((): number | null => {
    return getOptionPriceKobo(service, species, dogSize, groomingPackage);
  }, [getOptionPriceKobo, service, species, dogSize, groomingPackage]);

  const formatEstimateLabel = useCallback(
    (amountKobo: number | null): string => {
      if (loadingPricing) return 'Loading...';
      if (amountKobo === null) return 'Unavailable';
      return formatNaira(amountKobo);
    },
    [loadingPricing]
  );

  // Save booking context whenever it updates
  useEffect(() => {
    if (typeof window !== 'undefined' && service) {
      const priceKobo = getPriceKobo();
      const context: BookingContext = {
        service,
        species,
        dogSize,
        groomingPackage,
        calculatedPrice: priceKobo !== null ? Math.round(priceKobo / 100) : 0,
        step,
        selectedPet,
        groomingDate,
        groomingSlot,
        daycareMode,
        daycareStartDate,
        daycareEndDate,
        boardingCheckIn,
        boardingCheckOut,
      };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(context));
    }
  }, [
    service,
    species,
    dogSize,
    groomingPackage,
    getPriceKobo,
    step,
    selectedPet,
    groomingDate,
    groomingSlot,
    daycareMode,
    daycareStartDate,
    daycareEndDate,
    boardingCheckIn,
    boardingCheckOut,
  ]);

  // Handle service selection (Step 2 -> Step 3)
  const handleSelectService = (selected: ServiceType) => {
    setService(selected);
    setStep(2);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Continue to Auth or Step 5
  const handleContinueFromServiceOptions = () => {
    if (user) {
      // Already authenticated, proceed directly to Step 5 (resume context)
      setStep(4);
    } else {
      // Require Authentication
      setStep(3);
    }
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Fetch customer's pets from database (guarded against cross-tab user changes & stale responses)
  const fetchPets = useCallback(async (expectedUserId?: string) => {
    const targetUserId = expectedUserId ?? activeUserIdRef.current;
    if (!targetUserId) return;

    const reqSeq = ++petFetchSeqRef.current;
    setLoadingPets(true);
    setPetsError(null);
    try {
      const res = await fetch('/api/pets', { cache: 'no-store' });
      const data = await res.json();

      // Discard stale response or response returned after account changed
      if (reqSeq !== petFetchSeqRef.current || activeUserIdRef.current !== targetUserId) {
        return;
      }

      if (res.status === 401) {
        void revalidateSession();
        return;
      }

      if (res.ok && data.success) {
        setPets(data.pets);
        if (data.pets.length > 0) {
          setSelectedPet((prev) => {
            const exists = data.pets.some((p: SavedPet) => p.id === prev);
            return exists ? prev : data.pets[0].id;
          });
        } else {
          setSelectedPet('');
        }
      } else {
        setPetsError(data.error || 'Failed to load saved pets');
      }
    } catch {
      if (reqSeq === petFetchSeqRef.current && activeUserIdRef.current === targetUserId) {
        setPetsError('Unable to connect to the server to load pets.');
      }
    } finally {
      if (reqSeq === petFetchSeqRef.current) {
        setLoadingPets(false);
      }
    }
  }, [revalidateSession]);

  // Revalidate session and fetch pets whenever signed-in user enters or views step 4 or 5
  useEffect(() => {
    if (!user || (step !== 4 && step !== 5)) {
      return;
    }

    let cancelled = false;
    const syncAndLoadPets = async () => {
      const { user: verifiedUser, accountChanged } = await revalidateSession();
      if (cancelled || !verifiedUser || accountChanged) {
        return;
      }
      await fetchPets(verifiedUser.id);
    };

    void syncAndLoadPets();
    return () => {
      cancelled = true;
    };
  }, [user?.id, step, revalidateSession, fetchPets]);

  // Fetch Grooming Slots
  const fetchGroomingAvailability = useCallback(async (date: string) => {
    setLoadingGroomingSlots(true);
    setGroomingError(null);
    try {
      const res = await fetch(`/api/availability?service=GROOMING&startDate=${date}`);
      const data = await res.json();
      if (res.ok && data.slots) {
        setGroomingSlotsData(data.slots);
        const currentSlotObj = data.slots.find((s: { slotCode: string; available: boolean }) => s.slotCode === groomingSlot);
        if (!currentSlotObj || !currentSlotObj.available) {
          const firstAvail = data.slots.find((s: { available: boolean }) => s.available);
          if (firstAvail) setGroomingSlot(firstAvail.slotCode);
        }
      } else {
        setGroomingError(data.error || 'Failed to check grooming availability');
      }
    } catch {
      setGroomingError('Unable to connect to availability service');
    } finally {
      setLoadingGroomingSlots(false);
    }
  }, [groomingSlot]);

  // Fetch Daycare Availability
  const fetchDaycareAvailability = useCallback(async (start: string, end: string) => {
    setLoadingDaycareAvail(true);
    setDaycareError(null);
    try {
      const res = await fetch(`/api/availability?service=DAYCARE&startDate=${start}&endDate=${end}`);
      const data = await res.json();
      if (res.ok) {
        setDaycareAvailData(data);
      } else {
        setDaycareError(data.error || 'Failed to check daycare availability');
      }
    } catch {
      setDaycareError('Unable to connect to availability service');
    } finally {
      setLoadingDaycareAvail(false);
    }
  }, []);

  // Fetch Boarding Availability
  const fetchBoardingAvailability = useCallback(async (checkIn: string, checkOut: string) => {
    setLoadingBoardingAvail(true);
    setBoardingError(null);
    try {
      const res = await fetch(`/api/availability?service=BOARDING&startDate=${checkIn}&endDate=${checkOut}`);
      const data = await res.json();
      if (res.ok) {
        setBoardingAvailData(data);
      } else {
        setBoardingError(data.error || 'Failed to check boarding availability');
      }
    } catch {
      setBoardingError('Unable to connect to availability service');
    } finally {
      setLoadingBoardingAvail(false);
    }
  }, []);

  // Trigger availability checks when entering Step 5 or dates change
  useEffect(() => {
    if (step === 5 && service === 'grooming' && groomingDate) {
      fetchGroomingAvailability(groomingDate);
    }
  }, [step, service, groomingDate, fetchGroomingAvailability]);

  useEffect(() => {
    if (step === 5 && service === 'daycare') {
      const end = daycareMode === 'single' ? daycareStartDate : daycareEndDate;
      if (daycareStartDate && end && end >= daycareStartDate) {
        fetchDaycareAvailability(daycareStartDate, end);
      }
    }
  }, [step, service, daycareMode, daycareStartDate, daycareEndDate, fetchDaycareAvailability]);

  useEffect(() => {
    if (step === 5 && service === 'boarding') {
      if (boardingCheckIn && boardingCheckOut && boardingCheckOut > boardingCheckIn) {
        fetchBoardingAvailability(boardingCheckIn, boardingCheckOut);
      }
    }
  }, [step, service, boardingCheckIn, boardingCheckOut, fetchBoardingAvailability]);

  // Validation handlers: Sign In
  const handleSignInEmailBlur = () => {
    const err = validateRequired(signInEmail);
    if (err) {
      setSignInErrors((prev) => ({ ...prev, email: err }));
    } else if (EMAIL_REGEX.test(signInEmail.trim())) {
      setSignInErrors((prev) => ({ ...prev, email: undefined }));
    } else if (signInErrors.email === 'This field must not be empty') {
      setSignInErrors((prev) => ({ ...prev, email: undefined }));
    }
  };

  const handleSignInEmailChange = (val: string) => {
    setSignInEmail(val);
    if (signInErrors.email) {
      if (val.trim() && EMAIL_REGEX.test(val.trim())) {
        setSignInErrors((prev) => ({ ...prev, email: undefined }));
      } else if (signInErrors.email === 'This field must not be empty' && val.trim()) {
        setSignInErrors((prev) => ({ ...prev, email: undefined }));
      }
    }
  };

  const handleSignInCustomerIdBlur = () => {
    const err = validateCustomerId(signInCustomerId);
    if (err) {
      setSignInErrors((prev) => ({ ...prev, customerId: err }));
    } else {
      setSignInErrors((prev) => ({ ...prev, customerId: undefined }));
    }
  };

  const handleSignInCustomerIdChange = (val: string) => {
    setSignInCustomerId(val);
    if (signInErrors.customerId) {
      if (validateCustomerId(val) === undefined) {
        setSignInErrors((prev) => ({ ...prev, customerId: undefined }));
      } else if (signInErrors.customerId === 'This field must not be empty' && val.trim()) {
        setSignInErrors((prev) => ({ ...prev, customerId: undefined }));
      }
    }
  };

  const handleSignInPasswordBlur = () => {
    const err = validateRequired(signInPassword);
    if (err) {
      setSignInErrors((prev) => ({ ...prev, password: err }));
    } else {
      setSignInErrors((prev) => ({ ...prev, password: undefined }));
    }
  };

  const handleSignInPasswordChange = (val: string) => {
    setSignInPassword(val);
    if (val && signInErrors.password) {
      setSignInErrors((prev) => ({ ...prev, password: undefined }));
    }
  };

  // Sign In handler - Real server-side authentication
  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSuccessMsg(null);

    const errors: { email?: string; customerId?: string; password?: string } = {};
    const emailErr = validateEmail(signInEmail);
    if (emailErr) errors.email = emailErr;

    const customerIdErr = validateRequired(signInCustomerId);
    if (customerIdErr) errors.customerId = customerIdErr;

    const passwordErr = validateRequired(signInPassword);
    if (passwordErr) errors.password = passwordErr;

    if (Object.keys(errors).length > 0) {
      setSignInErrors(errors);
      return;
    }

    // Underlying 4-digit validation: generic authentication error on failure
    if (!isCustomerIdValid(signInCustomerId)) {
      setAuthError('Invalid Customer ID or password.');
      return;
    }

    setSignInErrors({});
    setAuthLoading(true);

    try {
      const res = await fetch('/api/auth/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: signInEmail.trim().toLowerCase(),
          customerId: signInCustomerId.trim(),
          password: signInPassword,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setAuthLoading(false);
        if (res.status === 403 || data.code === 'EMAIL_NOT_VERIFIED') {
          setAuthError(data.error || 'Verify your email first. Please check your inbox and verify your email before continuing.');
        } else {
          setAuthError(data.error || 'Invalid Customer ID or password.');
        }
        return;
      }

      setAuthLoading(false);
      authCheckSeqRef.current += 1;
      petFetchSeqRef.current += 1;
      const loggedUser: UserProfile = {
        id: data.user.id,
        customerId: data.user.customerId,
        name: data.user.name || signInEmail.trim().split('@')[0],
        email: data.user.email,
        phone: data.user.phone ?? null,
        role: data.user.role,
      };
      activeUserIdRef.current = loggedUser.id ?? null;
      setSessionNotice(null);
      setSignOutError(null);
      setUser(loggedUser);
      if (typeof window !== 'undefined') {
        sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(loggedUser));
      }
      setAuthSuccessMsg('Signed in successfully! Returning to your booking...');
      setTimeout(() => {
        setStep(4);
      }, 700);
    } catch {
      setAuthLoading(false);
      setAuthError('Unable to connect to the server. Please check your connection and try again.');
    }
  };

  // Validation handlers: Sign Up
  const handleSignUpNameChange = (val: string) => {
    setSignUpName(val);
    if (signUpErrors.name) {
      const err = validateFullName(val);
      if (!err) {
        setSignUpErrors((prev) => ({ ...prev, name: undefined }));
      }
    }
  };

  const handleSignUpNameBlur = () => {
    const err = validateFullName(signUpName);
    if (err) {
      setSignUpErrors((prev) => ({ ...prev, name: err }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, name: undefined }));
    }
  };

  const handleSignUpEmailChange = (val: string) => {
    setSignUpEmail(val);
    if (signUpErrors.email) {
      if (val.trim() && EMAIL_REGEX.test(val.trim())) {
        setSignUpErrors((prev) => ({ ...prev, email: undefined }));
      } else if (signUpErrors.email === 'This field must not be empty' && val.trim()) {
        setSignUpErrors((prev) => ({ ...prev, email: undefined }));
      }
    }
  };

  const handleSignUpEmailBlur = () => {
    const trimmed = signUpEmail.trim();
    if (!trimmed) {
      setSignUpErrors((prev) => ({ ...prev, email: 'This field must not be empty' }));
    } else if (!EMAIL_REGEX.test(trimmed)) {
      setSignUpErrors((prev) => ({ ...prev, email: 'Enter a valid email address' }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, email: undefined }));
    }
  };

  const handleSignUpPasswordChange = (val: string) => {
    setSignUpPassword(val);
    if (!showSignUpPasswordHint && val.length > 0) {
      setShowSignUpPasswordHint(true);
    }
    if (signUpErrors.password) {
      if (val.length >= 8) {
        setSignUpErrors((prev) => ({ ...prev, password: undefined }));
      }
    }
    if (signUpConfirmPassword && signUpErrors.confirmPassword) {
      const confirmErr = validateConfirmPassword(signUpConfirmPassword, val);
      if (!confirmErr) {
        setSignUpErrors((prev) => ({ ...prev, confirmPassword: undefined }));
      }
    }
  };

  const handleSignUpPasswordBlur = () => {
    const err = validatePassword(signUpPassword);
    if (err) {
      setSignUpErrors((prev) => ({ ...prev, password: err }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, password: undefined }));
    }
  };

  const handleSignUpConfirmPasswordChange = (val: string) => {
    setSignUpConfirmPassword(val);
    if (signUpErrors.confirmPassword) {
      const err = validateConfirmPassword(val, signUpPassword);
      if (!err) {
        setSignUpErrors((prev) => ({ ...prev, confirmPassword: undefined }));
      }
    }
  };

  const handleSignUpConfirmPasswordBlur = () => {
    const err = validateConfirmPassword(signUpConfirmPassword, signUpPassword);
    if (err) {
      setSignUpErrors((prev) => ({ ...prev, confirmPassword: err }));
    } else {
      setSignUpErrors((prev) => ({ ...prev, confirmPassword: undefined }));
    }
  };

  const isSignUpNameValid = isFullNameValid(signUpName);
  const isSignUpEmailValid = isEmailValid(signUpEmail);
  const isSignUpPasswordValid = isPasswordValid(signUpPassword);
  const isSignUpConfirmValid = isConfirmPasswordValid(signUpConfirmPassword, signUpPassword);

  const areAllSignUpFieldsValid = isSignUpNameValid && isSignUpEmailValid && isSignUpPasswordValid && isSignUpConfirmValid;
  const isSignUpFormValid = areAllSignUpFieldsValid && signUpAgreeToTerms;

  const handleDisabledSignUpClick = () => {
    const errors: typeof signUpErrors = {};
    const nameErr = validateFullName(signUpName);
    if (nameErr) errors.name = nameErr;

    const emailErr = validateEmail(signUpEmail);
    if (emailErr) errors.email = emailErr;

    const passwordErr = validatePassword(signUpPassword);
    if (passwordErr) errors.password = passwordErr;

    const confirmErr = validateConfirmPassword(signUpConfirmPassword, signUpPassword);
    if (confirmErr) errors.confirmPassword = confirmErr;

    if (!signUpAgreeToTerms) {
      errors.terms = 'You must agree to the Terms and Conditions to create an account.';
    }

    if (Object.keys(errors).length > 0) {
      setSignUpErrors((prev) => ({ ...prev, ...errors }));
    }
  };

  // Sign Up handler
  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSuccessMsg(null);

    const errors: {
      name?: string;
      email?: string;
      password?: string;
      confirmPassword?: string;
      terms?: string;
    } = {};

    const nameErr = validateFullName(signUpName);
    if (nameErr) errors.name = nameErr;

    const emailErr = validateEmail(signUpEmail);
    if (emailErr) errors.email = emailErr;

    const passwordErr = validatePassword(signUpPassword);
    if (passwordErr) errors.password = passwordErr;

    const confirmErr = validateConfirmPassword(signUpConfirmPassword, signUpPassword);
    if (confirmErr) errors.confirmPassword = confirmErr;

    if (!signUpAgreeToTerms) {
      errors.terms = 'You must agree to the Terms and Conditions to create an account.';
    }

    if (Object.keys(errors).length > 0) {
      setSignUpErrors(errors);
      return;
    }

    setSignUpErrors({});
    setAuthLoading(true);

    // Real database persistence via POST /api/auth/signup
    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: signUpName.trim(),
          email: signUpEmail.trim().toLowerCase(),
          password: signUpPassword,
          confirmPassword: signUpConfirmPassword,
          agreeToTerms: signUpAgreeToTerms,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setAuthLoading(false);
        setAuthError(data.error || 'Failed to create account. Please check your details.');
        return;
      }

      setAuthLoading(false);
      setBookSignUpVerificationPending(true);
      setBookSignUpRegisteredEmail(signUpEmail.trim().toLowerCase());
      setAuthError(null);
      setAuthSuccessMsg(null);
    } catch {
      setAuthLoading(false);
      setAuthError('Unable to connect to the server. Please check your connection and try again.');
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);

    try {
      const res = await fetch('/api/auth/signout', {
        method: 'POST',
        cache: 'no-store',
      });
      let data: { success?: boolean; error?: string } | null = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (!res.ok || !data?.success) {
        setSignOutError(
          data?.error ||
            'Could not confirm sign-out with the server. Your session is still active on this device; please check your connection and try again.'
        );
        if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return;
      }

      authCheckSeqRef.current += 1;
      activeUserIdRef.current = null;
      setUser(null);
      setSessionNotice(null);
      setSignOutError(null);
      resetUserScopedBookingState();
      setStep(3); // Return to auth gate upon confirmed sign-out
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
      }
    } catch {
      setSignOutError(
        'Could not confirm sign-out with the server due to a network error. Your session is still active on this device; please reconnect and try again.'
      );
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } finally {
      setSigningOut(false);
    }
  };

  // Add new pet handler - Real database persistence via POST /api/pets
  const handleSavePet = async () => {
    setSavePetError(null);
    const trimmed = newPetName.trim();
    if (!trimmed) {
      setSavePetError('Pet name is required.');
      return;
    }
    if (trimmed.length > 50) {
      setSavePetError('Pet name cannot exceed 50 characters.');
      return;
    }

    const weightCheck = parseOptionalPetWeight(newPetWeight);
    if (!weightCheck.ok) {
      setSavePetError(weightCheck.error);
      return;
    }
    const parsedWeight = weightCheck.value ?? undefined;

    setSavingPet(true);
    const { user: verifiedUser, accountChanged } = await revalidateSession();
    if (!verifiedUser || accountChanged) {
      setSavingPet(false);
      return;
    }

    try {
      const res = await fetch('/api/pets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmed,
          species: newPetSpecies,
          breed: newPetBreed.trim() || undefined,
          weightKg: parsedWeight,
          careNotes: newPetCareNotes.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setSavingPet(false);
        setSavePetError(data.error || 'Failed to save pet profile.');
        return;
      }

      const createdPet: SavedPet = data.pet;
      setPets((prev) => [createdPet, ...prev]);
      setSelectedPet(createdPet.id);
      setNewPetName('');
      setNewPetBreed('');
      setNewPetWeight('');
      setNewPetCareNotes('');
      setShowAddPetForm(false);
      setSavingPet(false);
    } catch {
      setSavingPet(false);
      setSavePetError('Network error while saving pet. Please try again.');
    }
  };

  const hasValidPhone = Boolean(user?.phone && isValidNigerianPhone(user.phone));

  return (
    <div className="min-h-screen bg-background text-on-background flex flex-col font-sans selection:bg-primary-container selection:text-on-primary-container">
      {/* Header */}
      <header className="sticky top-0 z-40 bg-surface/95 backdrop-blur-md transition-colors">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-20">
            {/* Brand Logo */}
            <Link
              href="/"
              className="flex items-center group focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-xl p-1"
              aria-label="Good Pets Home"
            >
              <Image
                src="/images/logo.svg"
                alt="Good Pets"
                width={160}
                height={37}
                priority
                className="h-9 sm:h-10 w-auto object-contain group-hover:scale-105 transition-transform"
              />
            </Link>

            {/* Header Right */}
            <div className="flex items-center gap-4">
              <Link
                href="/"
                className="type-label-large text-on-surface-variant hover:text-primary transition-colors flex items-center gap-1.5"
              >
                <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                </svg>
                <span className="hidden sm:inline">Back to Home</span>
              </Link>

              {user ? (
                <div className="flex items-center gap-3">
                  {(!user.role || user.role === 'CUSTOMER') && (
                    <Link
                      href="/dashboard"
                      className="type-label-large text-primary hover:text-on-primary-container px-3 py-1.5 rounded-full transition-colors"
                    >
                      My Dashboard
                    </Link>
                  )}
                  <div className="flex items-center gap-3 bg-surface-container-low px-3.5 py-1.5 rounded-full border border-outline-variant text-xs font-bold text-on-surface">
                    <span className="w-2 h-2 rounded-full bg-success"></span>
                    <span className="max-w-[120px] truncate">{user.name}</span>
                    <button
                      type="button"
                      disabled={signingOut}
                      onClick={() => void handleSignOut()}
                      className="text-primary hover:underline ml-1 font-semibold disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                      title="Sign Out"
                    >
                      {signingOut ? 'Signing out...' : 'Sign out'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => {
                    setAuthMode('signin');
                    setStep(3);
                  }}
                  className="type-label-large text-primary hover:text-on-primary-container px-5 py-2.5 rounded-full border border-primary/20 hover:border-primary transition-all cursor-pointer"
                >
                  Sign In
                </button>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Flow Content */}
      <main className="flex-1 max-w-5xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        {signOutError && (
          <div
            role="alert"
            aria-live="assertive"
            className="mb-6 p-4 rounded-xl border border-error/40 bg-error-container/20 text-error flex items-start justify-between gap-4 shadow-sm"
          >
            <div className="flex items-start gap-2.5 text-sm font-medium leading-relaxed">
              <CautionIcon className="w-5 h-5 text-error shrink-0 mt-0.5" />
              <div>
                <strong className="font-bold">Sign-out failed:</strong> {signOutError}
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="text-xs font-bold text-primary hover:underline disabled:opacity-50 cursor-pointer"
              >
                {signingOut ? 'Retrying...' : 'Retry Sign out'}
              </button>
              <button
                type="button"
                onClick={() => setSignOutError(null)}
                className="text-xs font-semibold text-on-surface-variant hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {sessionNotice && (
          <div
            role="status"
            aria-live="polite"
            className="mb-6 p-4 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 flex items-start justify-between gap-4 shadow-sm"
          >
            <div className="text-sm font-medium leading-relaxed">
              <strong className="font-bold">Session updated:</strong> {sessionNotice}
            </div>
            <button
              type="button"
              onClick={() => setSessionNotice(null)}
              className="text-xs font-bold text-amber-900 hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Progress Stepper */}
        <nav aria-label="Booking progress" className="mb-8">
          <ol className="flex items-center justify-between max-w-2xl mx-auto type-label-medium font-semibold text-on-surface-variant">
            <li className={`flex items-center gap-1.5 sm:gap-2 ${step >= 1 ? 'text-primary font-bold' : ''}`}>
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                  step > 1
                    ? 'bg-primary text-on-primary'
                    : step === 1
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {step > 1 ? '✓' : '1'}
              </span>
              <span className="hidden sm:inline">Service</span>
            </li>
            <span className="h-0.5 w-4 sm:w-10 bg-outline-variant"></span>
            <li className={`flex items-center gap-1.5 sm:gap-2 ${step >= 2 ? 'text-primary font-bold' : ''}`}>
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                  step > 2
                    ? 'bg-primary text-on-primary'
                    : step === 2
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {step > 2 ? '✓' : '2'}
              </span>
              <span className="hidden sm:inline">Details</span>
            </li>
            <span className="h-0.5 w-4 sm:w-10 bg-outline-variant"></span>
            <li className={`flex items-center gap-1.5 sm:gap-2 ${step >= 3 ? 'text-primary font-bold' : ''}`}>
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                  step > 3
                    ? 'bg-primary text-on-primary'
                    : step === 3
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {step > 3 ? '✓' : '3'}
              </span>
              <span className="hidden sm:inline">Account</span>
            </li>
            <span className="h-0.5 w-4 sm:w-10 bg-outline-variant"></span>
            <li className={`flex items-center gap-1.5 sm:gap-2 ${step >= 4 ? 'text-primary font-bold' : ''}`}>
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                  step > 4
                    ? 'bg-primary text-on-primary'
                    : step === 4
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {step > 4 ? '✓' : '4'}
              </span>
              <span className="hidden sm:inline">Pet</span>
            </li>
            <span className="h-0.5 w-3 sm:w-8 bg-outline-variant"></span>
            <li className={`flex items-center gap-1 sm:gap-1.5 ${step >= 5 ? 'text-primary font-bold' : ''}`}>
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                  step > 5
                    ? 'bg-primary text-on-primary'
                    : step === 5
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {step > 5 ? '✓' : '5'}
              </span>
              <span className="hidden sm:inline">Dates</span>
            </li>
            <span className="h-0.5 w-3 sm:w-8 bg-outline-variant"></span>
            <li className={`flex items-center gap-1 sm:gap-1.5 ${step >= 6 ? 'text-primary font-bold' : ''}`}>
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                  step === 6
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                6
              </span>
              <span className="hidden sm:inline">Review</span>
            </li>
          </ol>
        </nav>

        {/* STEP 1: CHOOSE A SERVICE */}
        {step === 1 && (
          <div className="space-y-6 animate-fadeIn max-w-2xl mx-auto">
            <div className="space-y-1">
              <h1 className="type-headline-large font-bold text-on-surface tracking-tight">
                What would you like to book?
              </h1>
              <p className="type-body-medium text-on-surface-variant">
                Select a service to see packages, availability and pricing.
              </p>
            </div>

            {!loadingPricing && (pricingLoadError || Object.keys(pricingItems).length === 0) && (
              <div className="p-4 rounded-xl border border-error bg-error-container/25 text-xs space-y-1.5">
                <p className="font-bold text-error">Pricing Currently Unavailable</p>
                <p className="text-on-surface-variant">
                  {pricingLoadError || 'No active service prices are configured in the database right now. Bookings cannot proceed until pricing is configured.'}
                </p>
                <button
                  type="button"
                  onClick={() => void fetchPricingCatalog()}
                  className="font-bold text-primary hover:underline"
                >
                  Retry loading prices
                </button>
              </div>
            )}

            <div className="space-y-3">
              {/* Row 1: Grooming */}
              {(() => {
                const lowestGroomingKobo = getLowestGroomingPriceKobo(pricingItems);
                const groomingDisabled = !loadingPricing && lowestGroomingKobo === null;
                return (
                  <button
                    type="button"
                    disabled={groomingDisabled}
                    onClick={() => handleSelectService('grooming')}
                    className={`w-full group flex items-center justify-between gap-4 bg-surface border rounded-2xl px-5 py-4 transition-all text-left ${
                      groomingDisabled
                        ? 'border-outline-variant/60 opacity-60 cursor-not-allowed'
                        : 'border-outline-variant hover:border-primary hover:shadow-soft active:scale-[0.99] cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <span className="text-2xl shrink-0" aria-hidden="true">✂️</span>
                      <div className="min-w-0">
                        <div className="type-title-medium font-bold text-on-surface leading-tight">Grooming</div>
                        <div className="text-xs text-on-surface-variant mt-0.5">
                          Dogs &amp; cats · 90-min session ·{' '}
                          {loadingPricing ? (
                            <span className="type-label-large font-bold text-on-surface">Loading price...</span>
                          ) : lowestGroomingKobo !== null ? (
                            <>
                              packages from{' '}
                              <span className="type-label-large font-bold text-on-surface">
                                {formatNaira(lowestGroomingKobo)}
                              </span>
                            </>
                          ) : (
                            <span className="type-label-large font-bold text-error">Unavailable</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <svg
                      className="w-5 h-5 stroke-current stroke-2 fill-none text-primary shrink-0 opacity-0 group-hover:opacity-100 transition-opacity"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                    </svg>
                  </button>
                );
              })()}

              {/* Row 2: Daycare */}
              {(() => {
                const daycareKobo = getCatalogPriceAmountKobo(pricingItems, { serviceType: 'DAYCARE' });
                const daycareDisabled = !loadingPricing && daycareKobo === null;
                return (
                  <button
                    type="button"
                    disabled={daycareDisabled}
                    onClick={() => handleSelectService('daycare')}
                    className={`w-full group flex items-center justify-between gap-4 bg-surface border rounded-2xl px-5 py-4 transition-all text-left ${
                      daycareDisabled
                        ? 'border-outline-variant/60 opacity-60 cursor-not-allowed'
                        : 'border-outline-variant hover:border-primary hover:shadow-soft active:scale-[0.99] cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <span className="text-2xl shrink-0" aria-hidden="true">🐾</span>
                      <div className="min-w-0">
                        <div className="type-title-medium font-bold text-on-surface leading-tight">Daycare</div>
                        <div className="text-xs text-on-surface-variant mt-0.5">
                          8 AM – 8 PM ·{' '}
                          {loadingPricing ? (
                            <span className="type-label-large font-bold text-on-surface">Loading price...</span>
                          ) : daycareKobo !== null ? (
                            <>
                              <span className="type-label-large font-bold text-on-surface">
                                {formatNaira(daycareKobo)}
                              </span>{' '}
                              per pet / calendar day
                            </>
                          ) : (
                            <span className="type-label-large font-bold text-error">Unavailable</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <svg
                      className="w-5 h-5 stroke-current stroke-2 fill-none text-primary shrink-0 opacity-0 group-hover:opacity-100 transition-opacity"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                    </svg>
                  </button>
                );
              })()}

              {/* Row 3: Boarding */}
              {(() => {
                const boardingKobo = getCatalogPriceAmountKobo(pricingItems, { serviceType: 'BOARDING' });
                const boardingDisabled = !loadingPricing && boardingKobo === null;
                return (
                  <button
                    type="button"
                    disabled={boardingDisabled}
                    onClick={() => handleSelectService('boarding')}
                    className={`w-full group flex items-center justify-between gap-4 bg-surface border rounded-2xl px-5 py-4 transition-all text-left ${
                      boardingDisabled
                        ? 'border-outline-variant/60 opacity-60 cursor-not-allowed'
                        : 'border-outline-variant hover:border-primary hover:shadow-soft active:scale-[0.99] cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <span className="text-2xl shrink-0" aria-hidden="true">🌙</span>
                      <div className="min-w-0">
                        <div className="type-title-medium font-bold text-on-surface leading-tight">Boarding</div>
                        <div className="text-xs text-on-surface-variant mt-0.5">
                          Overnight · 24/7 supervision ·{' '}
                          {loadingPricing ? (
                            <span className="type-label-large font-bold text-on-surface">Loading price...</span>
                          ) : boardingKobo !== null ? (
                            <>
                              <span className="type-label-large font-bold text-on-surface">
                                {formatNaira(boardingKobo)}
                              </span>{' '}
                              per pet / night
                            </>
                          ) : (
                            <span className="type-label-large font-bold text-error">Unavailable</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <svg
                      className="w-5 h-5 stroke-current stroke-2 fill-none text-primary shrink-0 opacity-0 group-hover:opacity-100 transition-opacity"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                    </svg>
                  </button>
                );
              })()}
            </div>

            <p className="text-xs text-on-surface-variant text-center">
              Not sure?{' '}
              <a href="/#services" className="font-semibold text-primary underline underline-offset-2">
                Browse Services &amp; Pricing
              </a>
              {' '}on the home page first.
            </p>
          </div>
        )}

        {/* STEP 2: SERVICE-SPECIFIC BOOKING ENTRY */}
        {step === 2 && service && (
          <div className="space-y-8 animate-fadeIn max-w-3xl mx-auto">
            {/* Header with back navigation */}
            <div className="flex items-center justify-between pb-2">
              <button
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1.5 text-sm font-bold text-primary hover:underline"
              >
                <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
                Change Service
              </button>
              <span className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant bg-surface-container px-3 py-1 rounded-full">
                {service === 'grooming'
                  ? 'Grooming Details'
                  : service === 'daycare'
                  ? 'Daycare Details'
                  : 'Boarding Details'}
              </span>
            </div>

            {/* GROOMING ENTRY */}
            {service === 'grooming' && (
              <div className="space-y-8">
                <div>
                  <h1 className="type-headline-large font-bold text-on-surface">Grooming Packages</h1>
                  <p className="text-sm text-on-surface-variant mt-1">
                    Select your pet type and size to view tailored packages. Appointments last 90 minutes.
                  </p>
                </div>

                {/* Pet Species Selection */}
                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4">
                  <label className="type-label-large font-bold text-on-surface block">
                    What type of pet are you booking for?
                  </label>
                  <div className="grid grid-cols-2 gap-4">
                    <button
                      type="button"
                      onClick={() => {
                        setSpecies('dog');
                        setPackageSyncNotice(null);
                      }}
                      className={`flex items-center justify-center gap-3 py-3.5 px-4 rounded-xl border text-sm font-bold transition-all ${
                        species === 'dog'
                          ? 'border-primary bg-primary-container text-on-primary-container shadow-soft'
                          : 'border-outline-variant hover:border-outline text-on-surface'
                      }`}
                    >
                      <span>🐶</span>
                      <span>Dog</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSpecies('cat');
                        if (groomingPackage === 'premium') {
                          setGroomingPackage('full');
                        }
                      }}
                      className={`flex items-center justify-center gap-3 py-3.5 px-4 rounded-xl border text-sm font-bold transition-all ${
                        species === 'cat'
                          ? 'border-primary bg-primary-container text-on-primary-container shadow-soft'
                          : 'border-outline-variant hover:border-outline text-on-surface'
                      }`}
                    >
                      <span>🐱</span>
                      <span>Cat</span>
                    </button>
                  </div>
                </div>

                {/* Dog Size Selection (Only if Dog) */}
                {species === 'dog' && (
                  <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 animate-fadeIn">
                    <label className="type-label-large font-bold text-on-surface block">
                      Dog Weight & Size Tier
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <button
                        type="button"
                        onClick={() => setDogSize('small')}
                        className={`p-4 rounded-xl border text-left transition-all ${
                          dogSize === 'small'
                            ? 'border-primary bg-primary-container text-on-primary-container ring-2 ring-primary/20'
                            : 'border-outline-variant hover:border-outline text-on-surface'
                        }`}
                      >
                        <div className="font-bold text-sm">Small Dog</div>
                        <div className="text-xs text-on-surface-variant mt-0.5">Under 10 kg</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setDogSize('medium')}
                        className={`p-4 rounded-xl border text-left transition-all ${
                          dogSize === 'medium'
                            ? 'border-primary bg-primary-container text-on-primary-container ring-2 ring-primary/20'
                            : 'border-outline-variant hover:border-outline text-on-surface'
                        }`}
                      >
                        <div className="font-bold text-sm">Medium Dog</div>
                        <div className="text-xs text-on-surface-variant mt-0.5">10 – 25 kg</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setDogSize('large')}
                        className={`p-4 rounded-xl border text-left transition-all ${
                          dogSize === 'large'
                            ? 'border-primary bg-primary-container text-on-primary-container ring-2 ring-primary/20'
                            : 'border-outline-variant hover:border-outline text-on-surface'
                        }`}
                      >
                        <div className="font-bold text-sm">Large Dog</div>
                        <div className="text-xs text-on-surface-variant mt-0.5">Over 25 kg</div>
                      </button>
                    </div>
                  </div>
                )}

                {/* Packages Matrix */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="type-title-large font-bold text-on-surface">Available Packages</h2>
                    <span className="type-label-small font-semibold text-primary">90-minute appointment</span>
                  </div>

                  {species === 'dog' ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {(
                        [
                          {
                            id: 'basic' as const,
                            title: 'Basic Bath',
                            desc: 'Warm bath, ear cleaning, paw hygiene, and blow-dry.',
                          },
                          {
                            id: 'full' as const,
                            title: 'Full Groom',
                            desc: 'Bath, sanitary trim, nail clip, breed styling & ear care.',
                          },
                          {
                            id: 'premium' as const,
                            title: 'Premium Groom',
                            desc: 'Full styling, coat conditioning mask, paw balm & teeth brushing.',
                          },
                        ] as const
                      ).map((pkg) => {
                        const pkgKobo = getOptionPriceKobo('grooming', 'dog', dogSize, pkg.id);
                        const pkgUnavailable = !loadingPricing && pkgKobo === null;
                        return (
                          <div
                            key={pkg.id}
                            onClick={() => {
                              if (!pkgUnavailable) setGroomingPackage(pkg.id);
                            }}
                            className={`rounded-2xl p-5 border transition-all flex flex-col justify-between ${
                              pkgUnavailable
                                ? 'border-outline-variant/60 bg-surface-container-low opacity-60 cursor-not-allowed'
                                : groomingPackage === pkg.id
                                ? 'cursor-pointer border-primary bg-surface ring-2 ring-primary shadow-soft'
                                : 'cursor-pointer border-outline-variant bg-surface hover:border-outline'
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between">
                                <h3 className="type-title-medium font-bold text-on-surface">{pkg.title}</h3>
                                <input
                                  type="radio"
                                  name="grooming_package"
                                  disabled={pkgUnavailable}
                                  checked={groomingPackage === pkg.id}
                                  onChange={() => {
                                    if (!pkgUnavailable) setGroomingPackage(pkg.id);
                                  }}
                                  className="accent-primary"
                                />
                              </div>
                              <p className="text-xs text-on-surface-variant mt-2 leading-relaxed">
                                {pkg.desc}
                              </p>
                            </div>
                            <div className="mt-4 pt-2">
                              <div className={`type-headline-small font-extrabold ${pkgUnavailable ? 'text-error' : 'text-primary'}`}>
                                {formatEstimateLabel(pkgKobo)}
                              </div>
                              <div className="text-[11px] text-on-surface-variant capitalize">
                                For {dogSize} dog
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    /* Cat Packages */
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {(
                        [
                          {
                            id: 'basic' as const,
                            title: 'Basic Cat Groom',
                            desc: 'Gentle waterless bath or brush-out, ear cleaning, and nail trimming.',
                          },
                          {
                            id: 'full' as const,
                            title: 'Full Cat Groom',
                            desc: 'De-shedding treatment, gentle coat bath & dry, sanitary trim & ear care.',
                          },
                        ] as const
                      ).map((pkg) => {
                        const pkgKobo = getOptionPriceKobo('grooming', 'cat', dogSize, pkg.id);
                        const pkgUnavailable = !loadingPricing && pkgKobo === null;
                        return (
                          <div
                            key={pkg.id}
                            onClick={() => {
                              if (!pkgUnavailable) setGroomingPackage(pkg.id);
                            }}
                            className={`rounded-2xl p-5 border transition-all flex flex-col justify-between ${
                              pkgUnavailable
                                ? 'border-outline-variant/60 bg-surface-container-low opacity-60 cursor-not-allowed'
                                : groomingPackage === pkg.id
                                ? 'cursor-pointer border-primary bg-surface ring-2 ring-primary shadow-soft'
                                : 'cursor-pointer border-outline-variant bg-surface hover:border-outline'
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between">
                                <h3 className="font-bold text-on-surface text-base">{pkg.title}</h3>
                                <input
                                  type="radio"
                                  name="grooming_cat_package"
                                  disabled={pkgUnavailable}
                                  checked={groomingPackage === pkg.id}
                                  onChange={() => {
                                    if (!pkgUnavailable) setGroomingPackage(pkg.id);
                                  }}
                                  className="accent-primary"
                                />
                              </div>
                              <p className="text-xs text-on-surface-variant mt-2 leading-relaxed">
                                {pkg.desc}
                              </p>
                            </div>
                            <div className="mt-4 pt-2">
                              <div className={`type-headline-small font-extrabold ${pkgUnavailable ? 'text-error' : 'text-primary'}`}>
                                {formatEstimateLabel(pkgKobo)}
                              </div>
                              <div className="text-[11px] text-on-surface-variant">All cats</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="bg-surface-container-low rounded-xl p-4 border border-outline-variant/70 text-xs text-on-surface-variant flex items-start gap-2.5">
                  <span className="text-primary text-base leading-none">ℹ️</span>
                  <span>
                    Grooming appointments are 90 minutes. Availability is subject to existing booking rules and live slot capacity. No account is needed to explore options.
                  </span>
                </div>
              </div>
            )}

            {/* DAYCARE ENTRY */}
            {service === 'daycare' && (
              <div className="space-y-6">
                <div>
                  <h1 className="type-headline-large font-bold text-on-surface">Daycare Booking</h1>
                  <p className="text-sm text-on-surface-variant mt-1">
                    Care, exercise, and attention in Victoria Island, Lagos.
                  </p>
                </div>

                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4">
                  <div className="flex items-start justify-between flex-wrap gap-4">
                    <div>
                      <div className="text-xs uppercase tracking-wider font-bold text-on-surface-variant">
                        Daycare Price
                      </div>
                      <div className="text-3xl font-extrabold text-primary mt-1">
                        {formatEstimateLabel(getCatalogPriceAmountKobo(pricingItems, { serviceType: 'DAYCARE' }))}{' '}
                        <span className="text-sm font-normal text-on-surface-variant">
                          per pet / calendar day
                        </span>
                      </div>
                    </div>
                    <div className="bg-secondary-container text-on-secondary-container px-3.5 py-1.5 rounded-full text-xs font-bold">
                      Operating Hours: 8 AM – 8 PM
                    </div>
                  </div>

                  <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-on-surface-variant">
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>Supervised play areas grouped by temperament and size</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>Scheduled hydration, meal breaks, and quiet rest periods</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>Pickups permitted any time before 8:00 PM closing</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>All calendar days included with both end dates counted</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* BOARDING ENTRY */}
            {service === 'boarding' && (
              <div className="space-y-6">
                <div>
                  <h1 className="type-headline-large font-bold text-on-surface">Boarding Booking</h1>
                  <p className="text-sm text-on-surface-variant mt-1">
                    Safe overnight pet boarding with continuous 24/7 staff supervision.
                  </p>
                </div>

                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4">
                  <div className="flex items-start justify-between flex-wrap gap-4">
                    <div>
                      <div className="text-xs uppercase tracking-wider font-bold text-on-surface-variant">
                        Boarding Price
                      </div>
                      <div className="text-3xl font-extrabold text-primary mt-1">
                        {formatEstimateLabel(getCatalogPriceAmountKobo(pricingItems, { serviceType: 'BOARDING' }))}{' '}
                        <span className="text-sm font-normal text-on-surface-variant">
                          per pet / night
                        </span>
                      </div>
                    </div>
                    <div className="bg-secondary-container text-on-secondary-container px-3.5 py-1.5 rounded-full text-xs font-bold">
                      Check-in/Check-out: 8 PM – 8 AM Window
                    </div>
                  </div>

                  <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-on-surface-variant">
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>Private, climate-controlled, sanitized sleeping suites</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>Overnight caregiver present at all hours for safety</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>Complimentary morning and evening outdoor breaks</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <span className="text-success font-bold">✓</span>
                      <span>Quantity counted by overnight stays from check-in to check-out</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Action Bar */}
            {(() => {
              const currentPriceKobo = getPriceKobo();
              const cannotProceed = loadingPricing || currentPriceKobo === null;
              return (
                <div className="pt-4 flex flex-col sm:flex-row items-center justify-between gap-4">
                  <div>
                    <span className="text-xs uppercase tracking-wider font-bold text-on-surface-variant">
                      Current Estimate
                    </span>
                    <div className={`text-2xl font-extrabold ${currentPriceKobo === null && !loadingPricing ? 'text-error' : 'text-on-surface'}`}>
                      {formatEstimateLabel(currentPriceKobo)}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={cannotProceed}
                    onClick={handleContinueFromServiceOptions}
                    className="type-label-large w-full sm:w-auto inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <span>{currentPriceKobo === null && !loadingPricing ? 'Price Unavailable' : 'Continue to Booking'}</span>
                    <svg className="w-5 h-5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                    </svg>
                  </button>
                </div>
              );
            })()}
          </div>
        )}

        {/* STEP 3: AUTHENTICATION GATE */}
        {step === 3 && (
          <div className="max-w-md mx-auto space-y-6 animate-fadeIn">
            {/* Header explaining why account is required */}
            <div className="text-center space-y-2">
              <div className="inline-flex p-3 rounded-2xl bg-secondary-container text-on-secondary-container mb-2">
                <svg className="w-6 h-6 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                  />
                </svg>
              </div>
              <h1 className="type-headline-large font-bold text-on-surface">
                {authMode === 'signin' ? 'Sign in to continue' : 'Create your account'}
              </h1>
              <p className="type-body-medium text-on-surface-variant max-w-sm mx-auto">
                An account is needed to save your pet’s profiles, secure your reserved place, and manage your bookings.
              </p>
            </div>

            {/* Current Selection summary chip */}
            <div className="bg-surface-container rounded-2xl p-3 border border-outline-variant flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="font-bold uppercase tracking-wider text-primary">
                  {service}
                </span>
                <span className="text-on-surface-variant">•</span>
                <span className="text-on-surface font-semibold capitalize">
                  {service === 'grooming' ? `${species} (${groomingPackage})` : service}
                </span>
              </div>
              <span className="font-bold text-on-surface">{formatEstimateLabel(getPriceKobo())}</span>
            </div>

            {/* Tabs for Sign In vs Create Account */}
            <div className="flex rounded-full bg-surface-container-high p-1 border border-outline-variant">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signin');
                  setBookSignUpVerificationPending(false);
                  setAuthError(null);
                  setAuthSuccessMsg(null);
                }}
                aria-pressed={authMode === 'signin'}
                className={`flex-1 py-2 text-xs sm:text-sm font-bold rounded-full transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                  authMode === 'signin'
                    ? 'bg-surface text-on-surface shadow-soft'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signup');
                  setAuthError(null);
                  setAuthSuccessMsg(null);
                }}
                aria-pressed={authMode === 'signup'}
                className={`flex-1 py-2 text-xs sm:text-sm font-bold rounded-full transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                  authMode === 'signup'
                    ? 'bg-surface text-on-surface shadow-soft'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                Create Account
              </button>
            </div>

            {/* Success or Error messages */}
            {authSuccessMsg && (
              <div
                role="status"
                aria-live="polite"
                className="bg-success-container text-on-success-container p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2"
              >
                <span aria-hidden="true">✓</span>
                <span>{authSuccessMsg}</span>
              </div>
            )}
            {authError && (
              <div
                role="alert"
                aria-live="assertive"
                className="bg-error-container text-on-error-container p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2"
              >
                <span aria-hidden="true">⚠️</span>
                <span>{authError}</span>
              </div>
            )}

            {/* Sign In or Sign Up View */}
            {authMode === 'signup' && bookSignUpVerificationPending ? (
              <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-6 shadow-soft text-center animate-fadeIn">
                <div className="w-14 h-14 rounded-full bg-secondary-container text-on-secondary-container flex items-center justify-center mx-auto">
                  <svg
                    className="w-8 h-8 text-secondary"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                    <polyline points="22,6 12,13 2,6" />
                  </svg>
                </div>

                <div className="space-y-2">
                  <h2 className="type-title-large font-bold text-on-surface">
                    Check your email for your verification code
                  </h2>
                  <p className="type-body-medium text-on-surface-variant leading-relaxed">
                    We&apos;ve sent a six-digit verification code to{' '}
                    <span className="font-bold text-on-surface">{bookSignUpRegisteredEmail}</span>.
                  </p>
                  <p className="type-body-medium text-on-surface-variant text-xs leading-relaxed">
                    Please enter the code to verify your account. Once verified, sign in below to continue your booking.
                  </p>
                </div>

                <div className="bg-surface-container rounded-xl p-4 text-xs text-on-surface-variant text-left space-y-2 border border-outline-variant/60">
                  <div className="font-bold text-on-surface flex items-center gap-1.5">
                    <span className="text-primary text-sm leading-none" aria-hidden="true">🔒</span>
                    <span>Your booking progress</span>
                  </div>
                  <ul className="list-disc list-inside space-y-1 text-on-surface-variant pl-1">
                    <li>Your selected service details are saved in this browser window.</li>
                    <li>
                      <span className="font-semibold text-on-surface">Capacity is not yet reserved</span> — your place is held once you complete the checkout step.
                    </li>
                    <li>Verification codes are valid for <strong>10 minutes</strong> and single-use.</li>
                  </ul>
                </div>

                <div className="space-y-3 pt-2">
                  <a
                    href={`/auth/verify?email=${encodeURIComponent(bookSignUpRegisteredEmail)}&returnUrl=/book`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all text-center cursor-pointer"
                  >
                    Enter Verification Code
                    <span className="sr-only"> (opens verification in new tab)</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signin');
                      setBookSignUpVerificationPending(false);
                      setSignInEmail(bookSignUpRegisteredEmail);
                      setAuthError(null);
                      setAuthSuccessMsg(null);
                    }}
                    className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-surface-container-high text-on-surface hover:bg-surface-container-highest px-6 py-3 rounded-full border border-outline-variant transition-all text-center cursor-pointer"
                  >
                    Already verified? Sign in here
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setBookSignUpVerificationPending(false);
                      setAuthError(null);
                    }}
                    className="type-label-medium w-full inline-flex items-center justify-center text-on-surface-variant hover:text-primary transition-colors py-1 text-center text-xs"
                  >
                    Use a different email address
                  </button>
                </div>
              </div>
            ) : authMode === 'signin' ? (
              <form noValidate onSubmit={handleSignIn} className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
                <div>
                  <label className="block type-label-medium font-bold text-on-surface mb-1" htmlFor="signin-email">
                    Email Address
                  </label>
                  <input
                    id="signin-email"
                    type="email"
                    value={signInEmail}
                    onChange={(e) => handleSignInEmailChange(e.target.value)}
                    onBlur={handleSignInEmailBlur}
                    placeholder="name@example.com"
                    autoComplete="email"
                    aria-invalid={!!signInErrors.email}
                    aria-describedby={signInErrors.email ? 'signin-email-error' : undefined}
                    className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      signInErrors.email ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                  {signInErrors.email && (
                    <div
                      id="signin-email-error"
                      role="alert"
                      className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                    >
                      <CautionIcon />
                      <span>{signInErrors.email}</span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block type-label-medium font-bold text-on-surface mb-1" htmlFor="signin-customer-id">
                    Customer ID
                  </label>
                  <input
                    id="signin-customer-id"
                    type="text"
                    inputMode="numeric"
                    value={signInCustomerId}
                    onChange={(e) => handleSignInCustomerIdChange(e.target.value)}
                    onBlur={handleSignInCustomerIdBlur}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault();
                      }
                    }}
                    autoComplete="off"
                    aria-invalid={!!signInErrors.customerId}
                    aria-describedby={signInErrors.customerId ? 'signin-customer-id-error' : undefined}
                    className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      signInErrors.customerId ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                  {signInErrors.customerId && (
                    <div
                      id="signin-customer-id-error"
                      role="alert"
                      className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                    >
                      <CautionIcon />
                      <span>{signInErrors.customerId}</span>
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-on-surface" htmlFor="signin-password">
                      Password
                    </label>
                    <Link
                      href="/auth?mode=reset&returnUrl=/book"
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      Forgot password?
                    </Link>
                  </div>
                  <div className="relative">
                    <input
                      id="signin-password"
                      type={showSignInPassword ? 'text' : 'password'}
                      value={signInPassword}
                      onChange={(e) => handleSignInPasswordChange(e.target.value)}
                      onBlur={handleSignInPasswordBlur}
                      placeholder="••••••••"
                      autoComplete="current-password"
                      aria-invalid={!!signInErrors.password}
                      aria-describedby={signInErrors.password ? 'signin-password-error' : undefined}
                      className={`w-full pl-3.5 pr-11 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                        signInErrors.password ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowSignInPassword((prev) => !prev)}
                      aria-label={showSignInPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-on-surface-variant hover:text-on-surface focus:outline-none transition-colors"
                    >
                      {showSignInPassword ? <EyeOffIcon /> : <EyeIcon />}
                    </button>
                  </div>
                  {signInErrors.password && (
                    <div
                      id="signin-password-error"
                      role="alert"
                      className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                    >
                      <CautionIcon />
                      <span>{signInErrors.password}</span>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={authLoading}
                  className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  {authLoading ? (
                    <span className="flex items-center gap-2">
                      <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      Signing in...
                    </span>
                  ) : (
                    <span>Sign In & Continue Booking</span>
                  )}
                </button>

                <p className="text-center text-xs text-on-surface-variant pt-2">
                  Need an account?{' '}
                  <button
                    type="button"
                    onClick={() => setAuthMode('signup')}
                    className="font-bold text-primary hover:underline"
                  >
                    Create an account
                  </button>
                </p>
              </form>
            ) : (
              /* Create Account Form */
              <form noValidate onSubmit={handleSignUp} className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
                <div>
                  <label className="block type-label-medium font-bold text-on-surface mb-1" htmlFor="signup-name">
                    Full Name
                  </label>
                  <input
                    id="signup-name"
                    type="text"
                    value={signUpName}
                    onChange={(e) => handleSignUpNameChange(e.target.value)}
                    onBlur={handleSignUpNameBlur}
                    placeholder="e.g. Juliet Ogunleye"
                    autoComplete="name"
                    aria-invalid={!!signUpErrors.name}
                    aria-describedby={signUpErrors.name ? 'signup-name-error' : undefined}
                    className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      signUpErrors.name ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                  {signUpErrors.name && (
                    <div
                      id="signup-name-error"
                      role="alert"
                      className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                    >
                      <CautionIcon />
                      <span>{signUpErrors.name}</span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block type-label-medium font-bold text-on-surface mb-1" htmlFor="signup-email">
                    Email Address
                  </label>
                  <input
                    id="signup-email"
                    type="email"
                    value={signUpEmail}
                    onChange={(e) => handleSignUpEmailChange(e.target.value)}
                    onBlur={handleSignUpEmailBlur}
                    placeholder="name@example.com"
                    autoComplete="email"
                    aria-invalid={!!signUpErrors.email}
                    aria-describedby={signUpErrors.email ? 'signup-email-error' : undefined}
                    className={`w-full px-3.5 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                      signUpErrors.email ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                    }`}
                  />
                  {signUpErrors.email && (
                    <div
                      id="signup-email-error"
                      role="alert"
                      className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                    >
                      <CautionIcon />
                      <span>{signUpErrors.email}</span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block type-label-medium font-bold text-on-surface mb-1" htmlFor="signup-password">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="signup-password"
                      type={showSignUpPassword ? 'text' : 'password'}
                      value={signUpPassword}
                      onChange={(e) => handleSignUpPasswordChange(e.target.value)}
                      onBlur={handleSignUpPasswordBlur}
                      placeholder="At least 8 characters"
                      autoComplete="new-password"
                      aria-invalid={!!signUpErrors.password}
                      aria-describedby={
                        [
                          showSignUpPasswordHint ? 'signup-password-hint' : '',
                          signUpErrors.password ? 'signup-password-error' : '',
                        ]
                          .filter(Boolean)
                          .join(' ') || undefined
                      }
                      className={`w-full pl-3.5 pr-11 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                        signUpErrors.password ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowSignUpPassword((prev) => !prev)}
                      aria-label={showSignUpPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-on-surface-variant hover:text-on-surface focus:outline-none transition-colors"
                    >
                      {showSignUpPassword ? <EyeOffIcon /> : <EyeIcon />}
                    </button>
                  </div>
                  {showSignUpPasswordHint && (
                    <p id="signup-password-hint" className="type-body-small text-on-surface-variant mt-1">
                      Password must be at least 8 characters.
                    </p>
                  )}
                  {signUpErrors.password && (
                    <div
                      id="signup-password-error"
                      role="alert"
                      className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                    >
                      <CautionIcon />
                      <span>{signUpErrors.password}</span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block type-label-medium font-bold text-on-surface mb-1" htmlFor="signup-confirm-password">
                    Confirm Password
                  </label>
                  <div className="relative">
                    <input
                      id="signup-confirm-password"
                      type={showSignUpConfirmPassword ? 'text' : 'password'}
                      value={signUpConfirmPassword}
                      onChange={(e) => handleSignUpConfirmPasswordChange(e.target.value)}
                      onBlur={handleSignUpConfirmPasswordBlur}
                      placeholder="Confirm your password"
                      autoComplete="new-password"
                      aria-invalid={!!signUpErrors.confirmPassword}
                      aria-describedby={signUpErrors.confirmPassword ? 'signup-confirm-password-error' : undefined}
                      className={`w-full pl-3.5 pr-11 py-2.5 rounded-xl border type-body-medium bg-background text-on-background focus:outline-none focus:ring-2 focus:ring-primary ${
                        signUpErrors.confirmPassword ? 'border-error ring-1 ring-error focus:ring-error' : 'border-outline-variant'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowSignUpConfirmPassword((prev) => !prev)}
                      aria-label={showSignUpConfirmPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-on-surface-variant hover:text-on-surface focus:outline-none transition-colors"
                    >
                      {showSignUpConfirmPassword ? <EyeOffIcon /> : <EyeIcon />}
                    </button>
                  </div>
                  {signUpErrors.confirmPassword && (
                    <div
                      id="signup-confirm-password-error"
                      role="alert"
                      className="flex items-center gap-1.5 mt-1.5 text-xs text-error font-semibold"
                    >
                      <CautionIcon />
                      <span>{signUpErrors.confirmPassword}</span>
                    </div>
                  )}
                </div>

                {/* Terms and Conditions Acceptance Checkbox */}
                <div>
                  <div className="flex items-start gap-3 mt-1">
                    <div className="flex items-center h-5 mt-0.5">
                      <input
                        id="book-signup-terms"
                        type="checkbox"
                        checked={signUpAgreeToTerms}
                        onChange={(e) => {
                          setSignUpAgreeToTerms(e.target.checked);
                          if (signUpErrors.terms) {
                            setSignUpErrors((prev) => ({ ...prev, terms: undefined }));
                          }
                        }}
                        aria-invalid={!!signUpErrors.terms}
                        aria-describedby={signUpErrors.terms ? 'book-signup-terms-error' : undefined}
                        className={`h-4 w-4 rounded border text-primary focus:ring-2 focus:ring-primary focus:outline-none cursor-pointer transition-colors ${
                          signUpErrors.terms
                            ? 'border-error ring-1 ring-error'
                            : 'border-outline-variant'
                        }`}
                      />
                    </div>
                    <div className="type-body-medium text-xs text-on-surface leading-normal select-none">
                      <label
                        htmlFor="book-signup-terms"
                        className="cursor-pointer"
                      >
                        I agree to the{' '}
                      </label>
                      <a
                        href="/terms"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-bold text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                      >
                        Terms and Conditions
                        <span className="sr-only"> (opens in a new tab)</span>
                      </a>
                      .
                    </div>
                  </div>
                  {signUpErrors.terms && (
                    <div
                      id="book-signup-terms-error"
                      role="alert"
                      className="flex items-center gap-1.5 text-xs text-error mt-1.5 font-semibold"
                    >
                      <CautionIcon />
                      <span>{signUpErrors.terms}</span>
                    </div>
                  )}
                </div>

                <div
                  onClick={() => {
                    if (!isSignUpFormValid && !authLoading) {
                      handleDisabledSignUpClick();
                    }
                  }}
                  className={`w-full mt-2 ${!isSignUpFormValid ? 'cursor-not-allowed' : ''}`}
                >
                  <button
                    type="submit"
                    disabled={!isSignUpFormValid || authLoading}
                    className="type-label-large w-full inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed disabled:pointer-events-none"
                  >
                    {authLoading ? (
                      <span className="flex items-center gap-2">
                        <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                        </svg>
                        Creating account...
                      </span>
                    ) : (
                      <span>Create Account & Continue Booking</span>
                    )}
                  </button>
                </div>

                <p className="text-center text-xs text-on-surface-variant pt-2">
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signin');
                      setBookSignUpVerificationPending(false);
                    }}
                    className="font-bold text-primary hover:underline"
                  >
                    Sign in here
                  </button>
                </p>
              </form>
            )}

            <div className="text-center">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="text-xs font-bold text-on-surface-variant hover:text-primary transition-colors"
              >
                ← Back to Service Options
              </button>
            </div>
          </div>
        )}

        {/* STEP 4: RESUME BOOKING CONTEXT / NEXT STEP (STEP 5 OF PROMPT) */}
        {step === 4 && service && (
          <div className="max-w-2xl mx-auto space-y-6 animate-fadeIn">
            {/* Success Banner */}
            <div className="bg-success-container/70 border border-success/30 rounded-2xl p-4 flex items-start gap-3">
              <span className="text-success text-xl">✓</span>
              <div>
                <h3 className="text-sm font-bold text-on-success-container">
                  Authenticated as {user?.name || 'Customer'}
                </h3>
                <p className="text-xs text-on-success-container/90 mt-0.5">
                  Your booking context has been preserved and restored. Proceed with pet selection and booking dates.
                </p>
              </div>
            </div>

            {!hasValidPhone && (
              <div className="p-4 rounded-2xl bg-warning-container border border-warning/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs text-on-warning-container">
                  <p className="font-bold">Nigerian Phone Number Required Before Booking</p>
                  <p>
                    Add a valid Nigerian phone number (070, 080, 081, 090, 091, or +234) in My Profile so our Victoria Island reception can contact you.
                  </p>
                </div>
                <Link
                  href="/dashboard/profile?returnUrl=%2Fbook"
                  className="type-label-medium inline-flex items-center justify-center px-4 py-2 rounded-full bg-primary text-on-primary shadow-soft hover:brightness-105 shrink-0"
                >
                  Add Phone in My Profile →
                </Link>
              </div>
            )}

            {/* Preserved Booking Summary Card */}
            <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
              <div className="flex items-center justify-between pb-1">
                <span className="text-xs uppercase tracking-wider font-bold text-on-surface-variant">
                  Selected Service Details
                </span>
                <button
                  onClick={() => setStep(2)}
                  className="text-xs font-bold text-primary hover:underline"
                >
                  Modify Selection
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div>
                  <span className="text-on-surface-variant block">Service</span>
                  <span className="font-bold text-on-surface capitalize text-sm">{service}</span>
                </div>
                {service === 'grooming' && (
                  <>
                    <div>
                      <span className="text-on-surface-variant block">Species</span>
                      <span className="font-bold text-on-surface capitalize text-sm">{species}</span>
                    </div>
                    {species === 'dog' && (
                      <div>
                        <span className="text-on-surface-variant block">Dog Size</span>
                        <span className="font-bold text-on-surface capitalize text-sm">{dogSize}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-on-surface-variant block">Package</span>
                      <span className="font-bold text-on-surface capitalize text-sm">{groomingPackage}</span>
                    </div>
                  </>
                )}
                {service === 'daycare' && (
                  <div>
                    <span className="text-on-surface-variant block">Hours</span>
                    <span className="font-bold text-on-surface text-sm">8 AM – 8 PM</span>
                  </div>
                )}
                {service === 'boarding' && (
                  <div>
                    <span className="text-on-surface-variant block">Window</span>
                    <span className="font-bold text-on-surface text-sm">8 PM – 8 AM</span>
                  </div>
                )}
              </div>

              <div className="pt-2 flex items-center justify-between">
                <span className="text-xs font-bold text-on-surface-variant">Estimated Total:</span>
                <span className="text-2xl font-extrabold text-primary">
                  {formatEstimateLabel(getPriceKobo())}
                </span>
              </div>
              {packageSyncNotice && (
                <div className="p-3 rounded-xl border border-primary/40 bg-primary-container/30 text-xs text-on-surface flex items-start gap-2">
                  <span aria-hidden="true">ℹ️</span>
                  <span>{packageSyncNotice}</span>
                </div>
              )}
            </div>

            {/* Next Step Transition: Pet Selection */}
            <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold text-on-surface">
                    {service === 'grooming'
                      ? 'Select Pet & Appointment Time'
                      : service === 'daycare'
                      ? 'Select Pet & Daycare Dates'
                      : 'Select Pet & Stay Dates'}
                  </h2>
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    Choose which pet this {service} booking is for:
                  </p>
                </div>
              </div>

              {/* Pet selection options */}
              <div className="space-y-3">
                {loadingPets ? (
                  <div className="p-8 text-center bg-surface-container-low rounded-xl border border-outline-variant">
                    <div className="inline-block animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full mb-2" />
                    <p className="text-xs text-on-surface-variant">Loading your saved pets...</p>
                  </div>
                ) : petsError ? (
                  <div className="p-4 bg-error-container/20 border border-error rounded-xl flex items-center justify-between text-xs">
                    <span className="text-error font-medium">{petsError}</span>
                    <button
                      type="button"
                      onClick={() => void fetchPets()}
                      className="font-bold text-primary hover:underline ml-3"
                    >
                      Retry
                    </button>
                  </div>
                ) : pets.length === 0 ? (
                  <div className="p-6 text-center bg-surface-container-low rounded-xl border border-outline-variant space-y-1">
                    <p className="font-bold text-sm text-on-surface">No pet profiles yet</p>
                    <p className="text-xs text-on-surface-variant">
                      Add your pet below to associate them with this {service} booking.
                    </p>
                  </div>
                ) : (
                  pets.map((pet) => {
                    const isSelected = selectedPet === pet.id;
                    const tierRaw =
                      pet.species === 'DOG' && pet.weightKg !== null
                        ? calculateDogSizeTier(pet.weightKg)
                        : null;
                    const tier =
                      tierRaw === 'SMALL'
                        ? 'Small'
                        : tierRaw === 'MEDIUM'
                        ? 'Medium'
                        : tierRaw === 'LARGE'
                        ? 'Large'
                        : null;
                    const missingDogWeight = pet.species === 'DOG' && tier === null;
                    const details: string[] = [];
                    if (pet.breed) details.push(pet.breed);
                    if (pet.weightKg !== null) {
                      details.push(tier ? `${pet.weightKg} kg (${tier})` : `${pet.weightKg} kg`);
                    }
                    if (pet.careNotes) details.push(`Note: ${pet.careNotes}`);
                    const subtitle = details.length > 0 ? details.join(' • ') : (pet.species === 'DOG' ? 'Dog' : 'Cat');

                    return (
                      <div
                        key={pet.id}
                        onClick={() => {
                          setSelectedPet(pet.id);
                          syncSelectionWithPet(pet);
                        }}
                        className={`cursor-pointer p-4 rounded-xl border flex items-center justify-between gap-3 transition-all ${
                          isSelected
                            ? 'border-primary bg-primary-container/40 ring-1 ring-primary'
                            : 'border-outline-variant hover:border-outline'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="text-2xl shrink-0" role="img" aria-label={pet.species}>
                            {pet.species === 'CAT' ? '🐱' : '🐕'}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-sm text-on-surface">{pet.name}</span>
                              {missingDogWeight && (
                                <span className="px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container text-[10px] font-bold">
                                  Weight needed for grooming
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-on-surface-variant">{subtitle}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <Link
                            href={`/dashboard/pets?edit=${encodeURIComponent(pet.id)}&returnUrl=%2Fbook`}
                            onClick={(e) => e.stopPropagation()}
                            className="text-xs font-bold text-primary hover:underline"
                          >
                            {missingDogWeight ? 'Add Weight' : 'Edit'}
                          </Link>
                          <input
                            type="radio"
                            name="pet_select"
                            checked={isSelected}
                            onChange={() => {
                              setSelectedPet(pet.id);
                              syncSelectionWithPet(pet);
                            }}
                            className="accent-primary"
                          />
                        </div>
                      </div>
                    );
                  })
                )}

                {!showAddPetForm ? (
                  <button
                    type="button"
                    onClick={() => {
                      setNewPetSpecies(species === 'cat' ? 'CAT' : 'DOG');
                      setShowAddPetForm(true);
                    }}
                    className="w-full py-3 px-4 rounded-xl border border-dashed border-outline hover:border-primary text-xs font-bold text-primary transition-colors flex items-center justify-center gap-2"
                  >
                    <span>+</span>
                    <span>Add a new pet profile</span>
                  </button>
                ) : (
                  <div className="p-4 rounded-xl border border-outline-variant bg-surface-container-low space-y-3 animate-fadeIn">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-on-surface">Add New Pet</span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddPetForm(false);
                          setSavePetError(null);
                        }}
                        className="text-xs text-on-surface-variant hover:text-on-surface"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-[11px] font-bold text-on-surface-variant block mb-1">
                          Pet Name *
                        </label>
                        <input
                          type="text"
                          value={newPetName}
                          onChange={(e) => setNewPetName(e.target.value)}
                          placeholder="e.g. Luna"
                          className="w-full px-3 py-2 rounded-lg border border-outline-variant text-xs bg-surface text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-bold text-on-surface-variant block mb-1">
                          Species *
                        </label>
                        <select
                          value={newPetSpecies}
                          onChange={(e) => setNewPetSpecies(e.target.value as 'DOG' | 'CAT')}
                          className="w-full px-3 py-2 rounded-lg border border-outline-variant text-xs bg-surface text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                        >
                          <option value="DOG">Dog</option>
                          <option value="CAT">Cat</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] font-bold text-on-surface-variant block mb-1">
                          Breed (optional)
                        </label>
                        <input
                          type="text"
                          value={newPetBreed}
                          onChange={(e) => setNewPetBreed(e.target.value)}
                          placeholder="e.g. Golden Retriever"
                          className="w-full px-3 py-2 rounded-lg border border-outline-variant text-xs bg-surface text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-bold text-on-surface-variant block mb-1">
                          Weight in kg (optional)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          min={MIN_PET_WEIGHT_KG}
                          max={MAX_PET_WEIGHT_KG}
                          value={newPetWeight}
                          onChange={(e) => setNewPetWeight(e.target.value)}
                          placeholder="e.g. 18.5"
                          className="w-full px-3 py-2 rounded-lg border border-outline-variant text-xs bg-surface text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-on-surface-variant block mb-1">
                        Care Notes (optional)
                      </label>
                      <input
                        type="text"
                        value={newPetCareNotes}
                        onChange={(e) => setNewPetCareNotes(e.target.value)}
                        placeholder="e.g. Sensitive skin, timid around loud noises"
                        className="w-full px-3 py-2 rounded-lg border border-outline-variant text-xs bg-surface text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                    </div>
                    {savePetError && (
                      <p className="text-xs text-error font-semibold">{savePetError}</p>
                    )}
                    <button
                      type="button"
                      disabled={savingPet}
                      onClick={handleSavePet}
                      className="text-xs font-bold bg-primary text-on-primary px-4 py-2 rounded-full disabled:opacity-50 hover:brightness-105 active:scale-[0.98] transition-all"
                    >
                      {savingPet ? 'Saving Pet...' : 'Save Pet'}
                    </button>
                  </div>
                )}
              </div>

              {/* Progress Notice */}
              <div className="mt-6 pt-2 text-center space-y-2">
                <p className="text-xs text-on-surface-variant">
                  Pet selected: <strong>{pets.find((p) => p.id === selectedPet)?.name || 'None'}</strong>. Proceed to pick appointment or stay dates.
                </p>
                <button
                  type="button"
                  disabled={!selectedPet}
                  onClick={() => {
                    setStep(5);
                    if (typeof window !== 'undefined') {
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  }}
                  className="type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-40 cursor-pointer"
                >
                  <span>Proceed to Available Dates</span>
                  <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                  </svg>
                </button>
                {!selectedPet && (
                  <p className="text-[11px] text-on-surface-variant">
                    Please select a pet above to proceed to date selection.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* STEP 5: DATE SELECTION & AVAILABILITY */}
        {step === 5 && service && (
          <div className="max-w-3xl mx-auto space-y-6 animate-fadeIn">
            {/* Context Summary Header */}
            <div className="flex items-center justify-between pb-2">
              <button
                type="button"
                onClick={() => setStep(4)}
                className="inline-flex items-center gap-1.5 text-sm font-bold text-primary hover:underline"
              >
                <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
                Back to Pet Selection
              </button>
              <span className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant bg-surface-container px-3 py-1 rounded-full">
                Step 5 of 5 · Schedule &amp; Availability
              </span>
            </div>

            {/* Preserved Booking & Pet Details Banner */}
            {(() => {
              const activePet = pets.find((p) => p.id === selectedPet);
              const petWeight = activePet?.weightKg !== null && activePet?.weightKg !== undefined ? Number(activePet.weightKg) : null;
              const dogTier = activePet?.species === 'DOG' ? calculateDogSizeTier(petWeight) : null;

              return (
                <div className="bg-surface rounded-2xl border border-outline-variant p-5 shadow-soft space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs uppercase tracking-wider font-bold text-on-surface-variant">
                      Selected Service &amp; Pet
                    </span>
                    <button
                      type="button"
                      onClick={() => setStep(4)}
                      className="text-xs font-bold text-primary hover:underline"
                    >
                      Change Pet
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                    <div>
                      <span className="text-on-surface-variant block">Service</span>
                      <span className="font-bold text-on-surface capitalize text-sm">{service}</span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block">Pet Name</span>
                      <span className="font-bold text-on-surface text-sm">{activePet?.name || 'Selected Pet'}</span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block">Species</span>
                      <span className="font-bold text-on-surface capitalize text-sm">{activePet?.species === 'CAT' ? 'Cat' : 'Dog'}</span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block">
                        {service === 'grooming' ? 'Package / Tier' : 'Rate Basis'}
                      </span>
                      <span className="font-bold text-on-surface capitalize text-sm">
                        {service === 'grooming'
                          ? activePet?.species === 'DOG'
                            ? `${groomingPackage} (${dogTier || 'No weight'})`
                            : `${groomingPackage === 'premium' ? 'full' : groomingPackage}`
                          : service === 'daycare'
                          ? 'Per calendar day'
                          : 'Per night'}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* SERVICE-SPECIFIC DATE SELECTION */}
            {/* 1. GROOMING DATE & SLOT SELECTOR */}
            {service === 'grooming' && (() => {
              const activePet = pets.find((p) => p.id === selectedPet);
              const isDog = activePet?.species === 'DOG';
              const petWeight = activePet?.weightKg !== null && activePet?.weightKg !== undefined ? Number(activePet.weightKg) : null;
              const dogTier = isDog ? calculateDogSizeTier(petWeight) : null;
              const missingDogWeight = isDog && dogTier === null;

              // Price computation strictly from database PriceItem catalog
              let priceResult = null;
              let priceError: string | null = null;
              if (!missingDogWeight) {
                if (loadingPricing) {
                  priceError = 'Loading active service pricing...';
                } else {
                  try {
                    const effectivePkg = (
                      activePet?.species === 'CAT' && groomingPackage === 'premium' ? 'full' : groomingPackage
                    ).toUpperCase() as 'BASIC' | 'FULL' | 'PREMIUM';
                    priceResult = calculatePriceFromItems(
                      {
                        serviceType: 'GROOMING',
                        species: activePet?.species === 'CAT' ? 'CAT' : 'DOG',
                        weightKg: petWeight,
                        groomingPackage: effectivePkg,
                        quantity: 1,
                      },
                      pricingItems
                    );
                  } catch (e: any) {
                    priceError = e?.message || 'Service pricing is currently unavailable.';
                  }
                }
              }

              return (
                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-6 shadow-soft">
                  <div>
                    <h2 className="type-title-medium font-bold text-on-surface">
                      Choose Appointment Date &amp; Time Slot
                    </h2>
                    <p className="type-body-small text-on-surface-variant mt-0.5">
                      Grooming appointments are 90 minutes. 2 groomers are on duty across 3 daily slots (09:00, 12:00, 15:00 Africa/Lagos).
                    </p>
                  </div>

                  {missingDogWeight && (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-2">
                      <p className="font-bold text-error">Dog Weight Required (BR-003, FR-005)</p>
                      <p className="text-on-surface-variant">
                        Dog grooming prices require an accurate weight ({MIN_PET_WEIGHT_KG}–{MAX_PET_WEIGHT_KG} kg) to determine size tier (Small &lt;10kg, Medium 10–25kg, Large &gt;25kg).
                      </p>
                      <Link
                        href={
                          activePet
                            ? `/dashboard/pets?edit=${encodeURIComponent(activePet.id)}&returnUrl=%2Fbook`
                            : '/dashboard/pets?returnUrl=%2Fbook'
                        }
                        className="inline-flex items-center gap-1.5 font-bold text-primary hover:underline"
                      >
                        Edit {activePet?.name || 'Dog'} Weight in My Pets →
                      </Link>
                    </div>
                  )}

                  {!hasValidPhone && (
                    <div className="p-4 bg-warning-container border border-warning/40 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <span className="font-semibold text-on-warning-container">
                        A valid Nigerian phone number is required before proceeding to booking review.
                      </span>
                      <Link
                        href="/dashboard/profile?returnUrl=%2Fbook"
                        className="font-bold text-primary hover:underline shrink-0"
                      >
                        Add Phone in My Profile →
                      </Link>
                    </div>
                  )}

                  {/* Date Input */}
                  <div className="space-y-2">
                    <label htmlFor="grooming-date" className="type-label-medium font-bold text-on-surface block">
                      Select Date (Earliest: Tomorrow per BR-043)
                    </label>
                    <input
                      id="grooming-date"
                      type="date"
                      min={earliestDate}
                      value={groomingDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setGroomingDate(val);
                      }}
                      className="w-full sm:w-72 px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-primary text-sm font-semibold"
                    />
                    <p className="text-[11px] text-on-surface-variant">
                      Same-day bookings are not offered (BR-043). Earliest available date is {earliestDate}.
                    </p>
                  </div>

                  {/* Slot Selector */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="type-label-medium font-bold text-on-surface">
                        Available 90-Minute Slots for {groomingDate}
                      </label>
                      {loadingGroomingSlots && (
                        <span className="text-xs text-primary flex items-center gap-1.5">
                          <svg className="animate-spin h-3.5 w-3.5 text-primary" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                          </svg>
                          Checking slot capacity...
                        </span>
                      )}
                    </div>

                    {groomingError && (
                      <div className="p-3 bg-error-container/20 border border-error rounded-xl text-xs text-error font-medium">
                        {groomingError}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {GROOMING_SLOTS.map((defaultSlot) => {
                        const slotData = groomingSlotsData.find((s) => s.slotCode === defaultSlot.slotCode);
                        const isAvailable = slotData ? slotData.available : true;
                        const reason = slotData?.reason;
                        const isSelected = groomingSlot === defaultSlot.slotCode && isAvailable;

                        return (
                          <div
                            key={defaultSlot.slotCode}
                            onClick={() => {
                              if (isAvailable) setGroomingSlot(defaultSlot.slotCode);
                            }}
                            className={`p-4 rounded-xl border transition-all text-left flex flex-col justify-between ${
                              !isAvailable
                                ? 'bg-surface-container-high/40 border-outline-variant opacity-60 cursor-not-allowed'
                                : isSelected
                                ? 'bg-primary-container/40 border-primary ring-2 ring-primary cursor-pointer'
                                : 'bg-surface border-outline-variant hover:border-primary cursor-pointer'
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between">
                                <span className="type-title-medium font-bold text-on-surface">
                                  {defaultSlot.startTime}
                                </span>
                                <span
                                  className={`text-[10px] uppercase font-extrabold px-2 py-0.5 rounded-full ${
                                    isAvailable
                                      ? 'bg-success-container text-on-success-container'
                                      : 'bg-error-container text-on-error-container'
                                  }`}
                                >
                                  {isAvailable ? 'Available' : reason || 'Full'}
                                </span>
                              </div>
                              <p className="type-body-small text-on-surface-variant mt-1">
                                {defaultSlot.label}
                              </p>
                              <p className="text-[11px] text-on-surface-variant/80 mt-0.5">
                                90-minute grooming session
                              </p>
                            </div>

                            <div className="mt-3 pt-2 flex items-center justify-between">
                              <span className="text-[11px] text-on-surface-variant font-medium">
                                {isAvailable ? '2 places / slot' : 'No places left'}
                              </span>
                              <input
                                type="radio"
                                name="grooming_slot"
                                checked={isSelected}
                                disabled={!isAvailable}
                                onChange={() => isAvailable && setGroomingSlot(defaultSlot.slotCode)}
                                className="accent-primary"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Pricing Card */}
                  {priceResult && (
                    <div className="bg-surface-container-low rounded-xl border border-outline-variant p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-on-surface-variant">Grooming Fee ({priceResult.sizeTier ? `${priceResult.sizeTier} dog` : 'Cat'})</span>
                        <span className="font-bold text-on-surface">{priceResult.formattedUnitPrice}</span>
                      </div>
                      <div className="pt-2 flex items-center justify-between">
                        <span className="type-label-large font-bold text-on-surface">Estimated Total:</span>
                        <span className="type-headline-large font-extrabold text-primary">
                          {priceResult.formattedTotal}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Grooming Pricing Unavailable Error */}
                  {!missingDogWeight && !priceResult && priceError && (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1">
                      <p className="font-bold text-error">Pricing Unavailable</p>
                      <p className="text-on-surface-variant">{priceError}</p>
                    </div>
                  )}

                  {/* Review Error Notification */}
                  {reviewError && (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1 animate-fadeIn">
                      <p className="font-bold text-error">Validation / Availability Notice</p>
                      <p className="text-on-surface">{reviewError}</p>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="pt-4 flex flex-col sm:flex-row items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setStep(4)}
                      className="w-full sm:w-auto px-5 py-2.5 rounded-full border border-outline hover:border-primary text-xs font-bold text-on-surface hover:text-primary transition-colors cursor-pointer"
                    >
                      ← Back to Pet Selection
                    </button>
                    <button
                      type="button"
                      disabled={
                        !hasValidPhone ||
                        loadingReview ||
                        loadingPricing ||
                        !priceResult ||
                        missingDogWeight ||
                        !groomingSlot ||
                        loadingGroomingSlots ||
                        (groomingSlotsData.length > 0 &&
                          !groomingSlotsData.find((s) => s.slotCode === groomingSlot)?.available)
                      }
                      onClick={handleProceedToReview}
                      className="w-full sm:w-auto type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {loadingReview ? (
                        <span className="flex items-center gap-2">
                          <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                          </svg>
                          Validating Quote...
                        </span>
                      ) : (
                        <>
                          <span>Proceed to Booking Review</span>
                          <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                          </svg>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* 2. DAYCARE DATE SELECTOR */}
            {service === 'daycare' && (() => {
              const activePet = pets.find((p) => p.id === selectedPet);
              const effectiveEnd = daycareMode === 'single' ? daycareStartDate : daycareEndDate;
              const totalDays = daycareStartDate && effectiveEnd ? countDaycareDays(daycareStartDate, effectiveEnd) : 0;
              const isDateRangeValid = daycareStartDate && effectiveEnd && effectiveEnd >= daycareStartDate && totalDays > 0;

              let priceResult = null;
              let daycarePriceError: string | null = null;
              if (isDateRangeValid) {
                if (loadingPricing) {
                  daycarePriceError = 'Loading active daycare pricing...';
                } else {
                  try {
                    priceResult = calculatePriceFromItems(
                      {
                        serviceType: 'DAYCARE',
                        species: activePet?.species === 'CAT' ? 'CAT' : 'DOG',
                        quantity: totalDays,
                      },
                      pricingItems
                    );
                  } catch (e: any) {
                    daycarePriceError = e?.message || 'Daycare pricing is currently unavailable.';
                  }
                }
              }
              const daycareUnitKobo = getCatalogPriceAmountKobo(pricingItems, { serviceType: 'DAYCARE' });

              const isAvailable = daycareAvailData?.available ?? true;
              const firstUnavailable = daycareAvailData?.firstUnavailableDate;

              return (
                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-6 shadow-soft">
                  <div>
                    <h2 className="type-title-medium font-bold text-on-surface">
                      Select Daycare Date or Date Range
                    </h2>
                    <p className="type-body-small text-on-surface-variant mt-0.5">
                      Daycare hours: <strong>8:00 AM – 8:00 PM</strong> (Lagos Time). {formatEstimateLabel(daycareUnitKobo)} per pet / calendar day. Maximum {serviceConfigs.DAYCARE?.defaultCapacity ?? 20} daycare places per day.
                    </p>
                  </div>

                  {/* Mode Selector */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDaycareMode('single');
                        setDaycareEndDate(daycareStartDate);
                      }}
                      className={`px-4 py-2 rounded-full text-xs font-bold transition-all ${
                        daycareMode === 'single'
                          ? 'bg-primary text-on-primary shadow-soft'
                          : 'bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      Single Day
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDaycareMode('range');
                        if (daycareEndDate <= daycareStartDate) {
                          setDaycareEndDate(addDaysToDateString(daycareStartDate, 1));
                        }
                      }}
                      className={`px-4 py-2 rounded-full text-xs font-bold transition-all ${
                        daycareMode === 'range'
                          ? 'bg-primary text-on-primary shadow-soft'
                          : 'bg-surface-container border border-outline-variant text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      Consecutive Date Range
                    </button>
                  </div>

                  {/* Date Inputs */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label htmlFor="daycare-start" className="type-label-medium font-bold text-on-surface block">
                        {daycareMode === 'single' ? 'Service Date' : 'Start Date'}
                      </label>
                      <input
                        id="daycare-start"
                        type="date"
                        min={earliestDate}
                        value={daycareStartDate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setDaycareStartDate(val);
                          if (daycareMode === 'single' || val > daycareEndDate) {
                            setDaycareEndDate(val);
                          }
                        }}
                        className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-primary text-sm font-semibold"
                      />
                    </div>

                    {daycareMode === 'range' && (
                      <div className="space-y-1.5">
                        <label htmlFor="daycare-end" className="type-label-medium font-bold text-on-surface block">
                          End Date (Inclusive)
                        </label>
                        <input
                          id="daycare-end"
                          type="date"
                          min={daycareStartDate || earliestDate}
                          value={daycareEndDate}
                          onChange={(e) => setDaycareEndDate(e.target.value)}
                          className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-primary text-sm font-semibold"
                        />
                      </div>
                    )}
                  </div>

                  {/* Availability Status Banner */}
                  {loadingDaycareAvail ? (
                    <div className="p-4 bg-surface-container-low border border-outline-variant rounded-xl flex items-center gap-2 text-xs text-primary">
                      <svg className="animate-spin h-4 w-4 text-primary" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      Checking daycare capacity for {totalDays} calendar day(s)...
                    </div>
                  ) : daycareError ? (
                    <div className="p-4 bg-error-container/20 border border-error rounded-xl text-xs text-error font-medium">
                      {daycareError}
                    </div>
                  ) : isAvailable ? (
                    <div className="p-4 bg-success-container/60 border border-success/30 rounded-xl flex items-center justify-between text-xs">
                      <span className="font-bold text-on-success-container flex items-center gap-2">
                        <span className="text-base">✓</span>
                        Daycare Available: All {totalDays} day(s) have open capacity.
                      </span>
                      <span className="text-[11px] font-semibold text-on-success-container/80">
                        {totalDays} day(s) · 8 AM – 8 PM
                      </span>
                    </div>
                  ) : (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1">
                      <p className="font-bold text-error">Selected Range Unavailable</p>
                      <p className="text-on-surface-variant">
                        One or more selected days are fully booked or closed (First unavailable: <strong>{firstUnavailable}</strong>). Please choose alternative dates.
                      </p>
                    </div>
                  )}

                  {/* Pricing Card */}
                  {priceResult && (
                    <div className="bg-surface-container-low rounded-xl border border-outline-variant p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-on-surface-variant">
                          Daycare Rate ({priceResult.formattedUnitPrice} × {priceResult.quantity} day{priceResult.quantity > 1 ? 's' : ''})
                        </span>
                        <span className="font-bold text-on-surface">{priceResult.formattedTotal}</span>
                      </div>
                      <div className="pt-2 flex items-center justify-between">
                        <span className="type-label-large font-bold text-on-surface">Estimated Total:</span>
                        <span className="type-headline-large font-extrabold text-primary">
                          {priceResult.formattedTotal}
                        </span>
                      </div>
                    </div>
                  )}

                  {isDateRangeValid && !priceResult && daycarePriceError && (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1">
                      <p className="font-bold text-error">Pricing Unavailable</p>
                      <p className="text-on-surface-variant">{daycarePriceError}</p>
                    </div>
                  )}

                  {/* Review Error Notification */}
                  {reviewError && (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1 animate-fadeIn">
                      <p className="font-bold text-error">Validation / Availability Notice</p>
                      <p className="text-on-surface">{reviewError}</p>
                    </div>
                  )}

                  {!hasValidPhone && (
                    <div className="p-4 bg-warning-container border border-warning/40 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <span className="font-semibold text-on-warning-container">
                        A valid Nigerian phone number is required before proceeding to booking review.
                      </span>
                      <Link
                        href="/dashboard/profile?returnUrl=%2Fbook"
                        className="font-bold text-primary hover:underline shrink-0"
                      >
                        Add Phone in My Profile →
                      </Link>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="pt-4 flex flex-col sm:flex-row items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setStep(4)}
                      className="w-full sm:w-auto px-5 py-2.5 rounded-full border border-outline hover:border-primary text-xs font-bold text-on-surface hover:text-primary transition-colors cursor-pointer"
                    >
                      ← Back to Pet Selection
                    </button>
                    <button
                      type="button"
                      disabled={!hasValidPhone || loadingReview || loadingPricing || !priceResult || !isDateRangeValid || loadingDaycareAvail || !isAvailable}
                      onClick={handleProceedToReview}
                      className="w-full sm:w-auto type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {loadingReview ? (
                        <span className="flex items-center gap-2">
                          <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                          </svg>
                          Validating Quote...
                        </span>
                      ) : (
                        <>
                          <span>Proceed to Booking Review</span>
                          <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                          </svg>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* 3. BOARDING DATE SELECTOR */}
            {service === 'boarding' && (() => {
              const activePet = pets.find((p) => p.id === selectedPet);
              const totalNights = boardingCheckIn && boardingCheckOut ? countBoardingNights(boardingCheckIn, boardingCheckOut) : 0;
              const isStayValid = boardingCheckIn && boardingCheckOut && boardingCheckOut > boardingCheckIn && totalNights > 0;

              let priceResult = null;
              let boardingPriceError: string | null = null;
              if (isStayValid) {
                if (loadingPricing) {
                  boardingPriceError = 'Loading active boarding pricing...';
                } else {
                  try {
                    priceResult = calculatePriceFromItems(
                      {
                        serviceType: 'BOARDING',
                        species: activePet?.species === 'CAT' ? 'CAT' : 'DOG',
                        quantity: totalNights,
                      },
                      pricingItems
                    );
                  } catch (e: any) {
                    boardingPriceError = e?.message || 'Boarding pricing is currently unavailable.';
                  }
                }
              }
              const boardingUnitKobo = getCatalogPriceAmountKobo(pricingItems, { serviceType: 'BOARDING' });

              const isAvailable = boardingAvailData?.available ?? true;
              const firstUnavailable = boardingAvailData?.firstUnavailableNight;

              return (
                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-6 shadow-soft">
                  <div>
                    <h2 className="type-title-medium font-bold text-on-surface">
                      Select Boarding Check-In &amp; Check-Out Dates
                    </h2>
                    <p className="type-body-small text-on-surface-variant mt-0.5">
                      Stay Window: Check-in from <strong>8:00 PM</strong>, Check-out by <strong>8:00 AM</strong> (Lagos Time). {formatEstimateLabel(boardingUnitKobo)} per pet / night.
                      Maximum {serviceConfigs.BOARDING?.defaultCapacity ?? 16} kennel spaces per night. The check-out day does not use a kennel space (BR-010).
                    </p>
                  </div>

                  {/* Dates Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label htmlFor="boarding-checkin" className="type-label-medium font-bold text-on-surface block">
                        Check-In Date (from 8:00 PM)
                      </label>
                      <input
                        id="boarding-checkin"
                        type="date"
                        min={earliestDate}
                        value={boardingCheckIn}
                        onChange={(e) => {
                          const val = e.target.value;
                          setBoardingCheckIn(val);
                          if (val >= boardingCheckOut) {
                            setBoardingCheckOut(addDaysToDateString(val, 1));
                          }
                        }}
                        className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-primary text-sm font-semibold"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="boarding-checkout" className="type-label-medium font-bold text-on-surface block">
                        Check-Out Date (by 8:00 AM)
                      </label>
                      <input
                        id="boarding-checkout"
                        type="date"
                        min={addDaysToDateString(boardingCheckIn || earliestDate, 1)}
                        value={boardingCheckOut}
                        onChange={(e) => setBoardingCheckOut(e.target.value)}
                        className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface focus:outline-none focus:ring-2 focus:ring-primary text-sm font-semibold"
                      />
                    </div>
                  </div>

                  {/* Availability Status Banner */}
                  {loadingBoardingAvail ? (
                    <div className="p-4 bg-surface-container-low border border-outline-variant rounded-xl flex items-center gap-2 text-xs text-primary">
                      <svg className="animate-spin h-4 w-4 text-primary" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      Checking kennel availability across {totalNights} night(s)...
                    </div>
                  ) : boardingError ? (
                    <div className="p-4 bg-error-container/20 border border-error rounded-xl text-xs text-error font-medium">
                      {boardingError}
                    </div>
                  ) : isAvailable ? (
                    <div className="p-4 bg-success-container/60 border border-success/30 rounded-xl flex items-center justify-between text-xs">
                      <span className="font-bold text-on-success-container flex items-center gap-2">
                        <span className="text-base">✓</span>
                        Kennel Available: All {totalNights} night(s) have open kennel places.
                      </span>
                      <span className="text-[11px] font-semibold text-on-success-container/80">
                        {totalNights} night(s) (8 PM – 8 AM)
                      </span>
                    </div>
                  ) : (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1">
                      <p className="font-bold text-error">Kennel Capacity Unavailable</p>
                      <p className="text-on-surface-variant">
                        One or more nights in your requested stay are fully booked or closed (First full night: <strong>{firstUnavailable}</strong>).
                        Please adjust your check-in or check-out dates.
                      </p>
                    </div>
                  )}

                  {/* Pricing Card */}
                  {priceResult && (
                    <div className="bg-surface-container-low rounded-xl border border-outline-variant p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-on-surface-variant">
                          Boarding Fee ({priceResult.formattedUnitPrice} × {priceResult.quantity} night{priceResult.quantity > 1 ? 's' : ''})
                        </span>
                        <span className="font-bold text-on-surface">{priceResult.formattedTotal}</span>
                      </div>
                      <div className="pt-2 flex items-center justify-between">
                        <span className="type-label-large font-bold text-on-surface">Estimated Total:</span>
                        <span className="type-headline-large font-extrabold text-primary">
                          {priceResult.formattedTotal}
                        </span>
                      </div>
                    </div>
                  )}

                  {isStayValid && !priceResult && boardingPriceError && (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1">
                      <p className="font-bold text-error">Pricing Unavailable</p>
                      <p className="text-on-surface-variant">{boardingPriceError}</p>
                    </div>
                  )}

                  {/* Review Error Notification */}
                  {reviewError && (
                    <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1 animate-fadeIn">
                      <p className="font-bold text-error">Validation / Availability Notice</p>
                      <p className="text-on-surface">{reviewError}</p>
                    </div>
                  )}

                  {!hasValidPhone && (
                    <div className="p-4 bg-warning-container border border-warning/40 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <span className="font-semibold text-on-warning-container">
                        A valid Nigerian phone number is required before proceeding to booking review.
                      </span>
                      <Link
                        href="/dashboard/profile?returnUrl=%2Fbook"
                        className="font-bold text-primary hover:underline shrink-0"
                      >
                        Add Phone in My Profile →
                      </Link>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="pt-4 flex flex-col sm:flex-row items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setStep(4)}
                      className="w-full sm:w-auto px-5 py-2.5 rounded-full border border-outline hover:border-primary text-xs font-bold text-on-surface hover:text-primary transition-colors cursor-pointer"
                    >
                      ← Back to Pet Selection
                    </button>
                    <button
                      type="button"
                      disabled={!hasValidPhone || loadingReview || loadingPricing || !priceResult || !isStayValid || loadingBoardingAvail || !isAvailable}
                      onClick={handleProceedToReview}
                      className="w-full sm:w-auto type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-6 py-3 rounded-full shadow-soft hover:shadow-medium transition-all disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {loadingReview ? (
                        <span className="flex items-center gap-2">
                          <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                          </svg>
                          Validating Quote...
                        </span>
                      ) : (
                        <>
                          <span>Proceed to Booking Review</span>
                          <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                          </svg>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* STEP 6: BOOKING REVIEW (STAGE 3) */}
        {step === 6 && reviewData && (
          <div className="max-w-3xl mx-auto space-y-6 animate-fadeIn">
            {/* Context Navigation Header */}
            <div className="flex items-center justify-between pb-2">
              <button
                type="button"
                disabled={creatingBooking}
                onClick={() => setStep(5)}
                className="inline-flex items-center gap-1.5 text-sm font-bold text-primary hover:underline cursor-pointer disabled:opacity-50"
              >
                <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
                Back to Edit Schedule
              </button>
              <span className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant bg-surface-container px-3 py-1 rounded-full">
                Step 6 of 6 · Booking Review
              </span>
            </div>

            {/* Advisory Quote Notice Banner */}
            <div className="bg-surface-container-low border border-outline-variant rounded-2xl p-4 flex items-start gap-3">
              <span className="text-primary text-xl">ℹ️</span>
              <div className="space-y-0.5">
                <h3 className="type-label-large font-bold text-on-surface">
                  Estimated Booking Quote
                </h3>
                <p className="type-body-small text-on-surface-variant">
                  {reviewData.disclaimer} Please review your selections, price breakdown, and policy conditions before continuing.
                </p>
              </div>
            </div>

            {/* 1. Pet & Service Summary Card */}
            <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
              <div className="flex items-center justify-between pb-1">
                <div className="flex items-center gap-2.5">
                  <span className="text-2xl" aria-hidden="true">
                    {reviewData.serviceType === 'GROOMING' ? '✂️' : reviewData.serviceType === 'DAYCARE' ? '🐾' : '🌙'}
                  </span>
                  <div>
                    <h2 className="type-title-medium font-bold text-on-surface capitalize">
                      {reviewData.serviceType.toLowerCase()} Service
                    </h2>
                    <span className="text-xs text-on-surface-variant">Selected pet and package details</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStep(4)}
                  className="text-xs font-bold text-primary hover:underline"
                >
                  Change Pet
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div>
                  <span className="text-on-surface-variant block font-medium">Pet Name</span>
                  <span className="type-body-medium font-bold text-on-surface">{reviewData.pet.name}</span>
                </div>
                <div>
                  <span className="text-on-surface-variant block font-medium">Species</span>
                  <span className="type-body-medium font-bold text-on-surface capitalize">
                    {reviewData.pet.species === 'CAT' ? 'Cat' : 'Dog'}
                  </span>
                </div>
                <div>
                  <span className="text-on-surface-variant block font-medium">Breed</span>
                  <span className="type-body-medium font-bold text-on-surface">{reviewData.pet.breed}</span>
                </div>
                <div>
                  <span className="text-on-surface-variant block font-medium">
                    {reviewData.pet.species === 'DOG' ? 'Weight & Size Tier' : 'Weight'}
                  </span>
                  <span className="type-body-medium font-bold text-on-surface">
                    {reviewData.pet.formattedWeight
                      ? reviewData.pet.sizeTier
                        ? `${reviewData.pet.formattedWeight} (${reviewData.pet.sizeTier})`
                        : reviewData.pet.formattedWeight
                      : 'Not recorded'}
                  </span>
                </div>
              </div>

              {reviewData.pet.careNotes && (
                <div className="p-3 bg-surface-container-low rounded-xl border border-outline-variant text-xs text-on-surface-variant">
                  <span className="font-bold text-on-surface mr-1.5">Care Notes:</span>
                  {reviewData.pet.careNotes}
                </div>
              )}
            </div>

            {/* 2. Schedule Details Card (Service-Specific) */}
            <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
              <div className="flex items-center justify-between pb-1">
                <div>
                  <h2 className="type-title-medium font-bold text-on-surface">
                    Appointment &amp; Stay Schedule
                  </h2>
                  <span className="text-xs text-on-surface-variant">Confirmed arrival and service schedule</span>
                </div>
                <button
                  type="button"
                  onClick={() => setStep(5)}
                  className="text-xs font-bold text-primary hover:underline"
                >
                  Edit Schedule
                </button>
              </div>

              {reviewData.serviceType === 'GROOMING' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <div>
                    <span className="text-on-surface-variant block font-medium">Appointment Date</span>
                    <span className="type-body-medium font-bold text-on-surface">{reviewData.schedule.appointmentDate}</span>
                  </div>
                  <div>
                    <span className="text-on-surface-variant block font-medium">Appointment Time</span>
                    <span className="type-body-medium font-bold text-on-surface">{reviewData.schedule.appointmentHours}</span>
                  </div>
                  <div>
                    <span className="text-on-surface-variant block font-medium">Session Duration</span>
                    <span className="type-body-medium font-bold text-on-surface">
                      {reviewData.schedule.durationMinutes} minutes ({reviewData.schedule.groomingPackage} Package)
                    </span>
                  </div>
                </div>
              )}

              {reviewData.serviceType === 'DAYCARE' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                    <div>
                      <span className="text-on-surface-variant block font-medium">
                        {reviewData.schedule.mode === 'single' ? 'Service Date' : 'Booking Period'}
                      </span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {reviewData.schedule.mode === 'single'
                          ? reviewData.schedule.startDate
                          : `${reviewData.schedule.startDate} to ${reviewData.schedule.endDate}`}
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Total Calendar Days</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {reviewData.schedule.totalDays} calendar day{reviewData.schedule.totalDays > 1 ? 's' : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Operating Hours</span>
                      <span className="type-body-medium font-bold text-on-surface">{reviewData.schedule.operatingHours}</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-on-surface-variant">
                    Drop-off begins at 8:00 AM; collection is required by 8:00 PM (Africa/Lagos).
                  </p>
                </div>
              )}

              {reviewData.serviceType === 'BOARDING' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                    <div>
                      <span className="text-on-surface-variant block font-medium">Check-In Date</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {reviewData.schedule.checkInDate} ({reviewData.schedule.checkInWindow})
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Check-Out Date</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {reviewData.schedule.checkOutDate} ({reviewData.schedule.checkOutWindow})
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Stay Length</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {reviewData.schedule.totalNights} night{reviewData.schedule.totalNights > 1 ? 's' : ''}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-on-surface-variant">
                    {reviewData.schedule.kennelRule}. Kennel capacity is allocated exclusively across the {reviewData.schedule.totalNights} overnight period(s).
                  </p>
                </div>
              )}
            </div>

            {/* 3. Itemized Price Breakdown Card */}
            <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
              <div className="pb-1">
                <h2 className="type-title-medium font-bold text-on-surface">
                  Itemized Price Breakdown
                </h2>
                <span className="text-xs text-on-surface-variant">
                  Calculated using exact integer kobo to prevent floating-point rounding errors
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between py-1">
                  <span className="text-on-surface-variant font-medium">
                    Base Rate ({reviewData.pricing.formattedUnitPrice} / {reviewData.pricing.quantityUnit})
                  </span>
                  <span className="font-semibold text-on-surface">
                    {reviewData.pricing.quantity} × {reviewData.pricing.formattedUnitPrice}
                  </span>
                </div>

                <div className="flex items-center justify-between py-1">
                  <span className="text-on-surface-variant font-medium">Subtotal</span>
                  <span className="type-body-medium font-bold text-on-surface">
                    {reviewData.pricing.formattedSubtotal}
                  </span>
                </div>

                <div className="pt-3 flex items-center justify-between bg-surface-container-low rounded-xl px-4 py-3">
                  <div>
                    <span className="type-label-large font-bold text-on-surface block">
                      Total Estimated Amount Payable
                    </span>
                    <span className="text-[11px] text-on-surface-variant">
                      Stored as {reviewData.pricing.totalKobo.toLocaleString()} kobo
                    </span>
                  </div>
                  <span className="type-headline-large font-extrabold text-primary">
                    {reviewData.pricing.formattedTotal}
                  </span>
                </div>
              </div>
            </div>

            {/* 4. Booking Policy Information Card */}
            <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
              <div className="pb-1">
                <h2 className="type-title-medium font-bold text-on-surface">
                  Booking Policies &amp; Terms
                </h2>
                <span className="text-xs text-on-surface-variant">
                  Please review our business and cancellation rules before proceeding
                </span>
              </div>

              <div className="space-y-3 text-xs">
                {/* Cancellation Policy */}
                <div className="flex items-start gap-3 p-3 rounded-xl bg-surface-container-low border border-outline-variant">
                  <span className="text-base text-primary shrink-0">🛡️</span>
                  <div>
                    <span className="font-bold text-on-surface block">No Cancellations or Refunds</span>
                    <p className="text-on-surface-variant mt-0.5">
                      {reviewData.policies.cancellation} Once payment is verified, bookings cannot be cancelled and no funds are refunded or credited.
                    </p>
                  </div>
                </div>

                {/* Rescheduling Policy */}
                <div className="flex items-start gap-3 p-3 rounded-xl bg-surface-container-low border border-outline-variant">
                  <span className="text-base text-primary shrink-0">📅</span>
                  <div>
                    <span className="font-bold text-on-surface block">Rescheduling Deadline</span>
                    <p className="text-on-surface-variant mt-0.5">
                      {reviewData.policies.rescheduling}
                    </p>
                    <p className="font-semibold text-primary mt-1">
                      Deadline: {reviewData.policies.rescheduleDeadline}.
                    </p>
                  </div>
                </div>

                {/* Health & Vaccination Policy */}
                <div className="flex items-start gap-3 p-3 rounded-xl bg-surface-container-low border border-outline-variant">
                  <span className="text-base text-primary shrink-0">💉</span>
                  <div>
                    <span className="font-bold text-on-surface block">In-Person Vaccination Evidence</span>
                    <p className="text-on-surface-variant mt-0.5">
                      {reviewData.policies.vaccinationNotice} Evidence must be verified at check-in counter (BR-007).
                    </p>
                  </div>
                </div>

                {/* Late Pickup Notice (if Daycare) */}
                {reviewData.policies.latePickupNotice && (
                  <div className="flex items-start gap-3 p-3 rounded-xl bg-surface-container-low border border-outline-variant">
                    <span className="text-base text-warning shrink-0">⚠️</span>
                    <div>
                      <span className="font-bold text-on-surface block">Daycare Closing &amp; Late Penalty</span>
                      <p className="text-on-surface-variant mt-0.5">
                        {reviewData.policies.latePickupNotice}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Creation Error Notification */}
            {createBookingError && (
              <div className="p-4 bg-error-container/30 border border-error rounded-xl text-xs space-y-1.5 animate-fadeIn">
                <p className="font-bold text-error">Booking Reservation Failed</p>
                <p className="text-on-surface">{createBookingError}</p>
                <button
                  type="button"
                  onClick={() => setStep(5)}
                  className="font-bold text-primary hover:underline block pt-1"
                >
                  Return to Schedule to select an alternative slot or date →
                </button>
              </div>
            )}

            {/* Actions & Navigation */}
            <div className="pt-4 flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-3 w-full sm:w-auto">
                <button
                  type="button"
                  disabled={creatingBooking}
                  onClick={() => setStep(5)}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-full border border-outline hover:border-primary text-xs font-bold text-on-surface hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
                >
                  ← Edit Schedule
                </button>
                <button
                  type="button"
                  disabled={creatingBooking}
                  onClick={() => setStep(4)}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-full border border-outline hover:border-primary text-xs font-bold text-on-surface hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
                >
                  Change Pet
                </button>
              </div>

              <button
                type="button"
                disabled={creatingBooking}
                onClick={handleCreateBooking}
                className="w-full sm:w-auto type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] px-8 py-3.5 rounded-full shadow-soft hover:shadow-medium transition-all cursor-pointer font-bold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {creatingBooking ? (
                  <span className="flex items-center gap-2">
                    <svg className="animate-spin h-4 w-4 text-current" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                    </svg>
                    Reserving Capacity...
                  </span>
                ) : (
                  <>
                    <span>Confirm &amp; Hold Capacity (Stage 4)</span>
                    <svg className="w-4 h-4 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                    </svg>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* STEP 7: BOOKING & PAYMENT LIFECYCLE (STAGE 5 ACTIVE PAYSTACK INTEGRATION) */}
        {step === 7 && (
          <div className="max-w-2xl mx-auto space-y-6 animate-fadeIn">
            {/* 1. Verification Loading State (Return from Paystack) */}
            {verifyingPayment && (
              <div className="bg-surface rounded-2xl border border-outline-variant p-8 text-center space-y-4 shadow-soft">
                <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto" />
                <h2 className="type-title-large font-bold text-on-surface">
                  Verifying Payment with Paystack...
                </h2>
                <p className="type-body-small text-on-surface-variant max-w-md mx-auto">
                  Please hold on while we verify your transaction against the Paystack gateway and confirm your booking.
                </p>
              </div>
            )}

            {/* 2. Confirmed Booking State (Payment Succeeded & Verified) */}
            {!verifyingPayment && (confirmedBookingData || createdBooking?.status === 'CONFIRMED') && (
              <div className="space-y-6">
                <div className="bg-success-container/90 border border-success/40 rounded-2xl p-6 text-center space-y-3 shadow-soft">
                  <div className="w-14 h-14 bg-success text-on-success rounded-full flex items-center justify-center mx-auto text-2xl font-bold shadow-soft">
                    ✓
                  </div>
                  <div>
                    <h1 className="type-headline-large font-extrabold text-on-success-container">
                      Booking Confirmed &amp; Paid!
                    </h1>
                    <p className="type-body-small text-on-success-container/90 mt-1">
                      Payment has been verified with Paystack test mode. Your booking is officially locked in.
                    </p>
                  </div>

                  <div className="bg-surface/90 rounded-2xl border border-outline-variant p-4 max-w-sm mx-auto shadow-sm">
                    <span className="text-[11px] uppercase tracking-wider font-bold text-on-surface-variant block">
                      Confirmed Reference
                    </span>
                    <span className="text-3xl font-mono font-black text-primary tracking-wider block mt-0.5">
                      {createdBooking?.reference}
                    </span>
                    <span className="inline-block mt-2 px-3 py-1 rounded-full text-xs font-bold bg-success text-on-success">
                      Status: CONFIRMED
                    </span>
                  </div>
                </div>

                {/* Booking Receipt Details */}
                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
                  <div className="pb-1 flex items-center justify-between">
                    <div>
                      <h2 className="type-title-medium font-bold text-on-surface">
                        Booking Summary
                      </h2>
                      <span className="text-xs text-on-surface-variant">
                        Location: Good Pets, Victoria Island, Lagos
                      </span>
                    </div>
                    <span className="px-3 py-1 bg-surface-container rounded-full text-xs font-bold text-on-surface">
                      Verified Payment
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                    <div>
                      <span className="text-on-surface-variant block font-medium">Service</span>
                      <span className="type-body-medium font-bold text-on-surface capitalize">
                        {createdBooking?.serviceType?.toLowerCase()}
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Pet</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {createdBooking?.petNameSnapshot} ({createdBooking?.petSpeciesSnapshot?.toLowerCase()})
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Dates / Slot</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {createdBooking?.serviceType === 'GROOMING'
                          ? `${createdBooking?.startDate} (${createdBooking?.slotCode})`
                          : `${createdBooking?.startDate} to ${createdBooking?.endDate}`}
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Quantity</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {createdBooking?.quantity}{' '}
                        {createdBooking?.serviceType === 'GROOMING'
                          ? 'session'
                          : createdBooking?.serviceType === 'DAYCARE'
                          ? 'days'
                          : 'nights'}
                      </span>
                    </div>
                  </div>

                  <div className="pt-3 flex items-center justify-between">
                    <div>
                      <span className="type-label-large font-bold text-on-surface block">
                        Total Amount Paid:
                      </span>
                      <span className="text-[11px] text-on-surface-variant">
                        Paystack Test Mode • Currency: NGN
                      </span>
                    </div>
                    <span className="type-headline-large font-extrabold text-success">
                      {createdBooking?.formattedTotal}
                    </span>
                  </div>
                </div>

                {/* Actions */}
                <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-4">
                  <Link
                    href="/dashboard"
                    className="w-full sm:w-auto px-6 py-3 rounded-full border border-primary text-xs font-bold text-primary hover:bg-primary-container/30 transition-colors text-center"
                  >
                    Go to My Dashboard
                  </Link>
                  <Link
                    href="/"
                    className="w-full sm:w-auto px-6 py-3 rounded-full border border-outline hover:border-primary text-xs font-bold text-on-surface hover:text-primary transition-colors text-center"
                  >
                    Return to Home
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatedBooking(null);
                      setConfirmedBookingData(null);
                      setReviewData(null);
                      setBookingIdempotencyKey('');
                      setStep(1);
                      if (typeof window !== 'undefined') {
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }
                    }}
                    className="w-full sm:w-auto px-6 py-3 rounded-full bg-primary text-on-primary hover:brightness-105 text-xs font-bold transition-all text-center"
                  >
                    Book Another Service
                  </button>
                </div>
              </div>
            )}

            {/* 3. Needs Attention State (Late payment after hold expiry; unit full per PRD BR-018) */}
            {!verifyingPayment && createdBooking?.status === 'NEEDS_ATTENTION' && (
              <div className="space-y-6">
                <div className="bg-warning-container/90 border border-warning/40 rounded-2xl p-6 text-center space-y-3 shadow-soft">
                  <div className="w-14 h-14 bg-warning text-on-warning rounded-full flex items-center justify-center mx-auto text-2xl font-bold shadow-soft">
                    !
                  </div>
                  <div>
                    <h1 className="type-headline-large font-extrabold text-on-warning-container">
                      Payment Received — Needs Attention
                    </h1>
                    <p className="type-body-small text-on-warning-container/90 mt-1">
                      Your payment was received, but the 10-minute hold had lapsed and the capacity unit for your chosen date is currently full.
                    </p>
                  </div>

                  <div className="bg-surface/90 rounded-2xl border border-outline-variant p-4 max-w-sm mx-auto shadow-sm">
                    <span className="text-[11px] uppercase tracking-wider font-bold text-on-surface-variant block">
                      Booking Reference
                    </span>
                    <span className="text-3xl font-mono font-black text-warning tracking-wider block mt-0.5">
                      {createdBooking.reference}
                    </span>
                    <span className="inline-block mt-2 px-3 py-1 rounded-full text-xs font-bold bg-warning text-on-warning">
                      Status: NEEDS_ATTENTION
                    </span>
                  </div>
                </div>

                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-3 shadow-soft">
                  <h3 className="type-title-medium font-bold text-on-surface">
                    What happens next?
                  </h3>
                  <p className="type-body-small text-on-surface-variant leading-relaxed">
                    Our front desk manager at Victoria Island has been alerted. We will contact you directly to reschedule your booking to the nearest available date or time without any extra charge.
                  </p>
                </div>

                <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-4">
                  <Link
                    href="/dashboard"
                    className="w-full sm:w-auto px-6 py-3 rounded-full border border-primary text-xs font-bold text-primary hover:bg-primary-container/30 transition-colors text-center"
                  >
                    Go to My Dashboard
                  </Link>
                  <Link
                    href="/"
                    className="w-full sm:w-auto px-6 py-3 rounded-full bg-primary text-on-primary hover:brightness-105 text-xs font-bold transition-all text-center"
                  >
                    Return to Home
                  </Link>
                </div>
              </div>
            )}

            {/* 4. Active Awaiting Payment State (PENDING_PAYMENT) */}
            {!verifyingPayment && createdBooking && createdBooking.status === 'PENDING_PAYMENT' && !confirmedBookingData && (
              <div className="space-y-6">
                {/* Hold Status & Timer */}
                <div className="bg-surface rounded-2xl border border-outline-variant p-5 shadow-soft space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <span className="text-2xl shrink-0" aria-hidden="true">⏳</span>
                      <div className="space-y-1">
                        <h3 className="type-title-medium font-bold text-on-surface">
                          10-Minute Capacity Hold Active
                        </h3>
                        <p className="type-body-small text-on-surface-variant">
                          Capacity is temporarily reserved. Complete payment before the timer expires to confirm your reservation.
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="text-[11px] uppercase tracking-wider font-bold text-on-surface-variant block">
                        Time Remaining
                      </span>
                      <span
                        className={`text-2xl font-mono font-black ${
                          holdRemainingSeconds !== null && holdRemainingSeconds < 120
                            ? 'text-error animate-pulse'
                            : 'text-primary'
                        }`}
                      >
                        {holdRemainingSeconds !== null
                          ? `${Math.floor(holdRemainingSeconds / 60)
                              .toString()
                              .padStart(2, '0')}:${(holdRemainingSeconds % 60)
                              .toString()
                              .padStart(2, '0')}`
                          : '10:00'}
                      </span>
                    </div>
                  </div>

                  {holdRemainingSeconds === 0 && (
                    <div className="bg-error-container text-on-error-container p-3 rounded-xl text-xs font-medium">
                      Hold has expired. Capacity units have been released. Please return to step 5 to select new dates.
                    </div>
                  )}
                </div>

                {/* Booking Reference Banner */}
                <div className="bg-surface rounded-2xl border border-outline-variant p-4 flex items-center justify-between shadow-sm">
                  <div>
                    <span className="text-[11px] uppercase tracking-wider font-bold text-on-surface-variant block">
                      Booking Reference
                    </span>
                    <span className="text-xl font-mono font-black text-primary">
                      {createdBooking.reference}
                    </span>
                  </div>
                  <span className="px-3 py-1 rounded-full text-xs font-bold bg-warning-container text-on-warning-container">
                    Pending Payment
                  </span>
                </div>

                {/* Persisted Booking Summary */}
                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
                  <div className="pb-1">
                    <h2 className="type-title-medium font-bold text-on-surface">
                      Booking Summary
                    </h2>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                    <div>
                      <span className="text-on-surface-variant block font-medium">Service</span>
                      <span className="type-body-medium font-bold text-on-surface capitalize">
                        {createdBooking.serviceType.toLowerCase()}
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Pet</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {createdBooking.petNameSnapshot} ({createdBooking.petSpeciesSnapshot.toLowerCase()})
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Dates / Slot</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {createdBooking.serviceType === 'GROOMING'
                          ? `${createdBooking.startDate} (${createdBooking.slotCode})`
                          : `${createdBooking.startDate} to ${createdBooking.endDate}`}
                      </span>
                    </div>
                    <div>
                      <span className="text-on-surface-variant block font-medium">Quantity</span>
                      <span className="type-body-medium font-bold text-on-surface">
                        {createdBooking.quantity}{' '}
                        {createdBooking.serviceType === 'GROOMING'
                          ? 'session'
                          : createdBooking.serviceType === 'DAYCARE'
                          ? 'days'
                          : 'nights'}
                      </span>
                    </div>
                  </div>

                  <div className="pt-3 flex items-center justify-between">
                    <div>
                      <span className="type-label-large font-bold text-on-surface block">
                        Payable Amount:
                      </span>
                      <span className="text-[11px] text-on-surface-variant">
                        Currency: NGN (Nigerian Naira)
                      </span>
                    </div>
                    <span className="type-headline-large font-extrabold text-primary">
                      {createdBooking.formattedTotal}
                    </span>
                  </div>
                </div>

                {/* Payment Channel Selection (PRD BR-017) */}
                <div className="bg-surface rounded-2xl border border-outline-variant p-6 space-y-4 shadow-soft">
                  <div>
                    <h3 className="type-title-medium font-bold text-on-surface">
                      Choose Payment Method
                    </h3>
                    <p className="type-body-small text-on-surface-variant mt-0.5">
                      Payments are securely processed via Paystack test mode. No real money moves.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setPaymentChannel('card')}
                      className={`p-4 rounded-xl border text-left flex items-start gap-3 transition-all cursor-pointer ${
                        paymentChannel === 'card'
                          ? 'border-primary bg-primary-container/20 ring-2 ring-primary/40'
                          : 'border-outline-variant hover:border-outline'
                      }`}
                    >
                      <span className="text-2xl" aria-hidden="true">💳</span>
                      <div>
                        <span className="type-label-large font-bold text-on-surface block">
                          Debit / Credit Card
                        </span>
                        <span className="text-xs text-on-surface-variant block mt-0.5">
                          Visa, Mastercard, Verve
                        </span>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPaymentChannel('bank_transfer')}
                      className={`p-4 rounded-xl border text-left flex items-start gap-3 transition-all cursor-pointer ${
                        paymentChannel === 'bank_transfer'
                          ? 'border-primary bg-primary-container/20 ring-2 ring-primary/40'
                          : 'border-outline-variant hover:border-outline'
                      }`}
                    >
                      <span className="text-2xl" aria-hidden="true">🏦</span>
                      <div>
                        <span className="type-label-large font-bold text-on-surface block">
                          Bank Transfer
                        </span>
                        <span className="text-xs text-on-surface-variant block mt-0.5">
                          Simulated Nigerian bank transfer
                        </span>
                      </div>
                    </button>
                  </div>

                  {paymentError && (
                    <div className="p-3 bg-error-container text-on-error-container rounded-xl text-xs font-medium">
                      {paymentError}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={initializingPayment || holdRemainingSeconds === 0}
                    onClick={handlePayWithPaystack}
                    className="w-full type-label-large inline-flex items-center justify-center gap-2 bg-primary text-on-primary hover:brightness-105 active:scale-[0.98] py-4 rounded-full shadow-soft hover:shadow-medium transition-all cursor-pointer font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {initializingPayment ? (
                      <span className="flex items-center gap-2">
                        <svg className="animate-spin h-5 w-5 text-current" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                        </svg>
                        Redirecting to Paystack...
                      </span>
                    ) : holdRemainingSeconds === 0 ? (
                      'Hold Expired'
                    ) : (
                      <>
                        <span>Pay {createdBooking.formattedTotal} via Paystack</span>
                        <svg className="w-5 h-5 stroke-current stroke-2 fill-none" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                        </svg>
                      </>
                    )}
                  </button>
                </div>

                {/* Back / Restart Action */}
                <div className="text-center pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setStep(5);
                    }}
                    className="text-xs text-on-surface-variant hover:text-primary transition-colors underline cursor-pointer"
                  >
                    ← Choose different dates or slot
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="py-6 bg-surface-container-lowest mt-12 text-center text-xs text-on-surface-variant">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <p>© {new Date().getFullYear()} Good Pets Ltd. Victoria Island, Lagos. All rights reserved.</p>
        </div>
      </footer>
    </div>
  );
}
