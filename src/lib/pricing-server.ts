import prisma from '@/lib/prisma';
import {
  buildPriceCatalogMap,
  calculatePriceFromItems,
  derivePriceKey,
  GroomingPackage,
  PriceCalculationParams,
  PriceCalculationResult,
  PriceItemRecord,
  PriceUnavailableError,
  PublicPricingCatalog,
  resolveBookingPriceKey,
  ServiceConfigRecord,
  ServiceType,
  SizeTier,
  Species,
} from '@/lib/pricing';

function toPriceItemRecord(row: {
  priceKey: string;
  serviceType: string;
  species: string | null;
  groomingPackage: string | null;
  sizeTier: string | null;
  amountKobo: number;
  isActive: boolean;
}): PriceItemRecord {
  return {
    priceKey: row.priceKey,
    serviceType: row.serviceType as ServiceType,
    species: (row.species as Species | null) ?? null,
    groomingPackage: (row.groomingPackage as GroomingPackage | null) ?? null,
    sizeTier: (row.sizeTier as SizeTier | null) ?? null,
    amountKobo: row.amountKobo,
    isActive: row.isActive,
  };
}

/**
 * Fetch active PriceItem records and ServiceConfig records directly from PostgreSQL.
 * Returns only active, positive-kobo items matching derivePriceKey(row).
 * Never silently falls back to hardcoded prices.
 */
export async function getDatabasePricingCatalog(): Promise<PublicPricingCatalog> {
  const [priceRows, configRows] = await Promise.all([
    prisma.priceItem.findMany({
      orderBy: [{ serviceType: 'asc' }, { priceKey: 'asc' }],
    }),
    prisma.serviceConfig.findMany({
      orderBy: { serviceType: 'asc' },
    }),
  ]);

  const normalizedItems = priceRows.map(toPriceItemRecord);
  const activeMap = buildPriceCatalogMap(normalizedItems);

  const serviceConfigs: Partial<Record<ServiceType, ServiceConfigRecord>> = {};
  for (const cfg of configRows) {
    const key = cfg.serviceType as ServiceType;
    serviceConfigs[key] = {
      serviceType: key,
      defaultCapacity: cfg.defaultCapacity,
      slotTimes: cfg.slotTimes,
      opensAt: cfg.opensAt,
      closesAt: cfg.closesAt,
    };
  }

  return {
    available: Object.keys(activeMap).length > 0,
    items: activeMap,
    serviceConfigs,
  };
}

/**
 * Canonical server-side booking pricing calculation backed by PostgreSQL PriceItem.
 * Validates domain rules (Dog weight, Cat != PREMIUM), reads the active PriceItem row,
 * verifies column/key integrity and positive integer amountKobo, and computes totals.
 * Never falls back to hardcoded prices.
 */
export async function calculateBookingPriceFromDb(
  params: PriceCalculationParams
): Promise<PriceCalculationResult> {
  const { priceKey } = resolveBookingPriceKey(params);

  const row = await prisma.priceItem.findUnique({
    where: { priceKey },
  });

  if (!row) {
    throw new PriceUnavailableError(
      `Pricing for this service option (${priceKey}) is not configured in the database.`,
      priceKey
    );
  }

  if (!row.isActive) {
    throw new PriceUnavailableError(
      `Pricing for this service option (${priceKey}) is currently inactive.`,
      priceKey
    );
  }

  const record = toPriceItemRecord(row);
  if (!Number.isInteger(record.amountKobo) || record.amountKobo <= 0) {
    throw new PriceUnavailableError(
      `Pricing for this service option (${priceKey}) has an invalid amount.`,
      priceKey
    );
  }

  if (derivePriceKey(record) !== row.priceKey || derivePriceKey(record) !== priceKey) {
    throw new PriceUnavailableError(
      `Pricing record for "${priceKey}" failed key integrity check.`,
      priceKey
    );
  }

  return calculatePriceFromItems(params, [record]);
}
