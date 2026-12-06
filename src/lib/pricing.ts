export type Species = 'DOG' | 'CAT';
export type ServiceType = 'GROOMING' | 'DAYCARE' | 'BOARDING';
export type GroomingPackage = 'BASIC' | 'FULL' | 'PREMIUM';
export type SizeTier = 'SMALL' | 'MEDIUM' | 'LARGE';

export interface PriceItemRecord {
  priceKey: string;
  serviceType: ServiceType;
  species: Species | null;
  groomingPackage: GroomingPackage | null;
  sizeTier: SizeTier | null;
  amountKobo: number;
  isActive: boolean;
}

export interface ServiceConfigRecord {
  serviceType: ServiceType;
  defaultCapacity: number;
  slotTimes: string[];
  opensAt: string;
  closesAt: string;
}

export interface PublicPricingCatalog {
  available: boolean;
  items: Record<string, PriceItemRecord>;
  serviceConfigs: Partial<Record<ServiceType, ServiceConfigRecord>>;
}

export class PricingError extends Error {
  statusCode: number;
  code: string;
  priceKey?: string;

  constructor(message: string, statusCode: number, code: string, priceKey?: string) {
    super(message);
    this.name = 'PricingError';
    this.statusCode = statusCode;
    this.code = code;
    this.priceKey = priceKey;
  }
}

export class PriceValidationError extends PricingError {
  constructor(message: string, code = 'INVALID_PRICING_INPUT', priceKey?: string) {
    super(message, 400, code, priceKey);
    this.name = 'PriceValidationError';
  }
}

export class PriceUnavailableError extends PricingError {
  constructor(message: string, priceKey?: string) {
    super(message, 503, 'PRICE_UNAVAILABLE', priceKey);
    this.name = 'PriceUnavailableError';
  }
}

/**
 * BR-003: Dog size tier boundaries
 * - Small: < 10 kg
 * - Medium: 10 kg to 25 kg (inclusive)
 * - Large: > 25 kg
 * - Cats have no size tier (returns null)
 */
export function calculateDogSizeTier(weightKg: number | null | undefined): SizeTier | null {
  if (weightKg === null || weightKg === undefined || Number.isNaN(weightKg) || weightKg <= 0) {
    return null;
  }
  if (weightKg < 10) return 'SMALL';
  if (weightKg <= 25) return 'MEDIUM';
  return 'LARGE';
}

export interface DerivePriceKeyInput {
  serviceType: ServiceType;
  species?: Species | null;
  groomingPackage?: GroomingPackage | null;
  sizeTier?: SizeTier | null;
}

/**
 * Canonical shared PriceItem key derivation function (PRD FR-048 / Pricing Rule).
 * Every PriceItem.priceKey in the database must equal derivePriceKey(row).
 */
export function derivePriceKey(input: DerivePriceKeyInput): string {
  const { serviceType, species, groomingPackage, sizeTier } = input;

  if (serviceType === 'DAYCARE') {
    if (species !== undefined && species !== null) {
      throw new PriceValidationError('Daycare pricing must not specify a species', 'INVALID_PRICE_KEY_TUPLE');
    }
    if (groomingPackage !== undefined && groomingPackage !== null) {
      throw new PriceValidationError('Daycare pricing must not specify a grooming package', 'INVALID_PRICE_KEY_TUPLE');
    }
    if (sizeTier !== undefined && sizeTier !== null) {
      throw new PriceValidationError('Daycare pricing must not specify a size tier', 'INVALID_PRICE_KEY_TUPLE');
    }
    return 'DAYCARE';
  }

  if (serviceType === 'BOARDING') {
    if (species !== undefined && species !== null) {
      throw new PriceValidationError('Boarding pricing must not specify a species', 'INVALID_PRICE_KEY_TUPLE');
    }
    if (groomingPackage !== undefined && groomingPackage !== null) {
      throw new PriceValidationError('Boarding pricing must not specify a grooming package', 'INVALID_PRICE_KEY_TUPLE');
    }
    if (sizeTier !== undefined && sizeTier !== null) {
      throw new PriceValidationError('Boarding pricing must not specify a size tier', 'INVALID_PRICE_KEY_TUPLE');
    }
    return 'BOARDING';
  }

  if (serviceType === 'GROOMING') {
    if (species !== 'DOG' && species !== 'CAT') {
      throw new PriceValidationError('Species (DOG or CAT) is required for grooming pricing', 'MISSING_SPECIES');
    }

    if (!groomingPackage || !['BASIC', 'FULL', 'PREMIUM'].includes(groomingPackage)) {
      throw new PriceValidationError('Valid grooming package (BASIC, FULL, or PREMIUM) is required', 'MISSING_GROOMING_PACKAGE');
    }

    if (species === 'CAT') {
      if (groomingPackage === 'PREMIUM') {
        throw new PriceValidationError('Premium Groom is not available for cats (FR-009)', 'INVALID_CAT_GROOMING_PACKAGE');
      }
      if (sizeTier !== undefined && sizeTier !== null) {
        throw new PriceValidationError('Cat grooming pricing must not specify a size tier', 'INVALID_PRICE_KEY_TUPLE');
      }
      return `GROOMING:CAT:${groomingPackage}`;
    }

    // DOG grooming
    if (!sizeTier || !['SMALL', 'MEDIUM', 'LARGE'].includes(sizeTier)) {
      throw new PriceValidationError('Dog weight/size tier is required to calculate grooming price (FR-005, BR-003)', 'MISSING_DOG_WEIGHT');
    }

    return `GROOMING:DOG:${sizeTier}:${groomingPackage}`;
  }

  throw new PriceValidationError(`Unsupported service type: ${String(serviceType)}`, 'UNSUPPORTED_SERVICE_TYPE');
}

export interface PriceCalculationParams {
  serviceType: ServiceType;
  species: Species;
  weightKg?: number | null;
  groomingPackage?: GroomingPackage | null;
  quantity?: number; // Days for daycare, Nights for boarding, 1 for grooming
  includeTax?: boolean; // Stage 3 Booking Review shows 2% tax; Stage 4 persisted Booking keeps totalKobo = unitPriceKobo * quantity
}

export interface PriceCalculationResult {
  priceKey: string;
  unitPriceKobo: number;
  quantity: number;
  subtotalKobo: number;
  taxKobo: number;
  taxRatePercent: number;
  totalWithTaxKobo: number;
  totalKobo: number;
  sizeTier: SizeTier | null;
  formattedUnitPrice: string;
  formattedSubtotal: string;
  formattedTax: string;
  formattedTotalWithTax: string;
  formattedTotal: string;
}

/**
 * Resolve booking parameters into a canonical PriceItem key and Dog SizeTier.
 */
export function resolveBookingPriceKey(params: {
  serviceType: ServiceType;
  species: Species;
  weightKg?: number | null;
  groomingPackage?: GroomingPackage | null;
}): { priceKey: string; sizeTier: SizeTier | null } {
  const { serviceType, species, weightKg, groomingPackage } = params;

  if (serviceType === 'DAYCARE') {
    return {
      priceKey: derivePriceKey({ serviceType: 'DAYCARE', species: null, groomingPackage: null, sizeTier: null }),
      sizeTier: null,
    };
  }

  if (serviceType === 'BOARDING') {
    return {
      priceKey: derivePriceKey({ serviceType: 'BOARDING', species: null, groomingPackage: null, sizeTier: null }),
      sizeTier: null,
    };
  }

  if (serviceType === 'GROOMING') {
    if (species === 'CAT') {
      if (groomingPackage === 'PREMIUM') {
        throw new PriceValidationError('Premium Groom is not available for cats (FR-009)', 'INVALID_CAT_GROOMING_PACKAGE');
      }
      if (!groomingPackage || (groomingPackage !== 'BASIC' && groomingPackage !== 'FULL')) {
        throw new PriceValidationError('Valid grooming package (BASIC or FULL) is required for cats', 'MISSING_GROOMING_PACKAGE');
      }
      return {
        priceKey: derivePriceKey({
          serviceType: 'GROOMING',
          species: 'CAT',
          groomingPackage,
          sizeTier: null,
        }),
        sizeTier: null,
      };
    }

    if (species === 'DOG') {
      const sizeTier = calculateDogSizeTier(weightKg);
      if (!sizeTier) {
        throw new PriceValidationError(
          'Dog weight is required to calculate grooming price (FR-005, BR-003)',
          'MISSING_DOG_WEIGHT'
        );
      }
      if (!groomingPackage || !['BASIC', 'FULL', 'PREMIUM'].includes(groomingPackage)) {
        throw new PriceValidationError('Valid grooming package (BASIC, FULL, or PREMIUM) is required for dogs', 'MISSING_GROOMING_PACKAGE');
      }
      return {
        priceKey: derivePriceKey({
          serviceType: 'GROOMING',
          species: 'DOG',
          groomingPackage,
          sizeTier,
        }),
        sizeTier,
      };
    }

    throw new PriceValidationError(`Unsupported species: ${String(species)}`, 'INVALID_SPECIES');
  }

  throw new PriceValidationError(`Unsupported service type: ${String(serviceType)}`, 'UNSUPPORTED_SERVICE_TYPE');
}

export function koboToNaira(amountKobo: number): number {
  return Math.round(amountKobo) / 100;
}

export function nairaToKobo(amountNaira: number): number {
  return Math.round(amountNaira * 100);
}

/**
 * Format integer kobo into Naira string cleanly (e.g. 1200000 -> ₦12,000, 54000 -> ₦540)
 */
export function formatNaira(amountKobo: number): string {
  const naira = Math.floor(amountKobo / 100);
  const kobo = amountKobo % 100;
  const formattedNaira = naira.toLocaleString('en-NG');
  if (kobo === 0) {
    return `₦${formattedNaira}`;
  }
  return `₦${formattedNaira}.${kobo.toString().padStart(2, '0')}`;
}

export function isValidActivePriceItem(item: PriceItemRecord | null | undefined): item is PriceItemRecord {
  if (!item || item.isActive !== true) return false;
  if (!Number.isInteger(item.amountKobo) || item.amountKobo <= 0) return false;
  try {
    const expectedKey = derivePriceKey({
      serviceType: item.serviceType,
      species: item.species ?? null,
      groomingPackage: item.groomingPackage ?? null,
      sizeTier: item.sizeTier ?? null,
    });
    return expectedKey === item.priceKey;
  } catch {
    return false;
  }
}

/**
 * Build a validated map of active PriceItem records keyed by priceKey.
 * Invalid, mismatched, negative/zero, or inactive items are excluded.
 */
export function buildPriceCatalogMap(
  items: PriceItemRecord[] | Record<string, PriceItemRecord> | null | undefined
): Record<string, PriceItemRecord> {
  if (!items) return {};
  const list = Array.isArray(items) ? items : Object.values(items);
  const map: Record<string, PriceItemRecord> = {};
  for (const item of list) {
    if (isValidActivePriceItem(item)) {
      map[item.priceKey] = item;
    }
  }
  return map;
}

export function getCatalogPriceAmountKobo(
  items: PriceItemRecord[] | Record<string, PriceItemRecord> | null | undefined,
  keyInput: DerivePriceKeyInput
): number | null {
  try {
    const key = derivePriceKey(keyInput);
    const map = Array.isArray(items) ? buildPriceCatalogMap(items) : items ?? {};
    const found = map[key];
    return isValidActivePriceItem(found) ? found.amountKobo : null;
  } catch {
    return null;
  }
}

export function getLowestGroomingPriceKobo(
  items: PriceItemRecord[] | Record<string, PriceItemRecord> | null | undefined
): number | null {
  const map = buildPriceCatalogMap(items);
  const groomingAmounts = Object.values(map)
    .filter((item) => item.serviceType === 'GROOMING')
    .map((item) => item.amountKobo);
  if (groomingAmounts.length === 0) return null;
  return Math.min(...groomingAmounts);
}

/**
 * Pure canonical calculation engine operating ONLY on provided active database PriceItem records.
 * Throws PriceUnavailableError if a matching active PriceItem record is missing or invalid.
 * Never falls back to hardcoded prices.
 */
export function calculatePriceFromItems(
  params: PriceCalculationParams,
  priceItems: PriceItemRecord[] | Record<string, PriceItemRecord> | null | undefined
): PriceCalculationResult {
  const { quantity = 1, includeTax = false } = params;

  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new PriceValidationError('Quantity must be a positive integer of at least 1', 'INVALID_QUANTITY');
  }

  const { priceKey, sizeTier } = resolveBookingPriceKey(params);

  const rawItem = Array.isArray(priceItems)
    ? priceItems.find((item) => item.priceKey === priceKey)
    : priceItems?.[priceKey];

  if (!rawItem) {
    throw new PriceUnavailableError(
      `Pricing for "${priceKey}" is not configured or unavailable.`,
      priceKey
    );
  }

  if (!rawItem.isActive) {
    throw new PriceUnavailableError(
      `Pricing for "${priceKey}" is currently inactive.`,
      priceKey
    );
  }

  if (!Number.isInteger(rawItem.amountKobo) || rawItem.amountKobo <= 0 || derivePriceKey(rawItem) !== priceKey) {
    throw new PriceUnavailableError(
      `Pricing record for "${priceKey}" is invalid.`,
      priceKey
    );
  }

  const unitPriceKobo = rawItem.amountKobo;
  const subtotalKobo = unitPriceKobo * quantity;
  const taxRatePercent = 2;
  const taxKobo = includeTax ? Math.round((subtotalKobo * taxRatePercent) / 100) : 0;
  const totalWithTaxKobo = subtotalKobo + taxKobo;
  const totalKobo = includeTax ? totalWithTaxKobo : subtotalKobo;

  return {
    priceKey,
    unitPriceKobo,
    quantity,
    subtotalKobo,
    taxKobo,
    taxRatePercent: includeTax ? taxRatePercent : 0,
    totalWithTaxKobo,
    totalKobo,
    sizeTier,
    formattedUnitPrice: formatNaira(unitPriceKobo),
    formattedSubtotal: formatNaira(subtotalKobo),
    formattedTax: formatNaira(taxKobo),
    formattedTotalWithTax: formatNaira(totalWithTaxKobo),
    formattedTotal: formatNaira(totalKobo),
  };
}

/**
 * Convenience wrapper requiring explicit PriceItem catalog/list.
 * Preserves name `calculatePrice` for callers while prohibiting unbacked/hardcoded lookups.
 */
export function calculatePrice(
  params: PriceCalculationParams & {
    priceItems: PriceItemRecord[] | Record<string, PriceItemRecord>;
  }
): PriceCalculationResult {
  const { priceItems, ...calcParams } = params;
  return calculatePriceFromItems(calcParams, priceItems);
}
