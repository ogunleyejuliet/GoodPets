import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

function loadEnvDefaults() {
  const applyFile = (filePath, override) => {
    if (!fs.existsSync(filePath)) return;
    for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (override || !(key in process.env)) {
        process.env[key] = val;
      }
    }
  };
  const shellHadDbUrl = Boolean(process.env.DATABASE_URL);
  applyFile(path.resolve(process.cwd(), '.env'), !shellHadDbUrl);
  applyFile(path.resolve(process.cwd(), '.env.local'), !shellHadDbUrl);
}

loadEnvDefaults();

const prisma = new PrismaClient();

/**
 * Shared key derivation matching src/lib/pricing.ts#derivePriceKey
 */
function derivePriceKey({ serviceType, species = null, groomingPackage = null, sizeTier = null }) {
  if (serviceType === 'DAYCARE') return 'DAYCARE';
  if (serviceType === 'BOARDING') return 'BOARDING';
  if (serviceType === 'GROOMING') {
    if (species === 'CAT') {
      if (groomingPackage !== 'BASIC' && groomingPackage !== 'FULL') {
        throw new Error(`Invalid cat grooming package: ${groomingPackage}`);
      }
      return `GROOMING:CAT:${groomingPackage}`;
    }
    if (species === 'DOG') {
      if (!sizeTier || !groomingPackage) {
        throw new Error(`Dog grooming requires sizeTier and groomingPackage`);
      }
      return `GROOMING:DOG:${sizeTier}:${groomingPackage}`;
    }
  }
  throw new Error(`Unsupported PriceItem tuple: ${JSON.stringify({ serviceType, species, groomingPackage, sizeTier })}`);
}

const SERVICE_CONFIGS = [
  {
    serviceType: 'GROOMING',
    defaultCapacity: 2,
    slotTimes: ['09:00', '12:00', '15:00'],
    opensAt: '08:00',
    closesAt: '20:00',
  },
  {
    serviceType: 'DAYCARE',
    defaultCapacity: 20,
    slotTimes: [],
    opensAt: '08:00',
    closesAt: '20:00',
  },
  {
    serviceType: 'BOARDING',
    defaultCapacity: 16,
    slotTimes: [],
    opensAt: '08:00',
    closesAt: '20:00',
  },
];

// Canonical baseline prices stored as integer kobo (1 NGN = 100 kobo) per PRD §8.4
const BASELINE_PRICE_SPECS = [
  // Flat-rate services
  { serviceType: 'DAYCARE', species: null, groomingPackage: null, sizeTier: null, amountKobo: 1200000 },
  { serviceType: 'BOARDING', species: null, groomingPackage: null, sizeTier: null, amountKobo: 2500000 },

  // Dog Grooming - Small (<10 kg)
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'SMALL', amountKobo: 1200000 },
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'FULL', sizeTier: 'SMALL', amountKobo: 2000000 },
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'PREMIUM', sizeTier: 'SMALL', amountKobo: 2500000 },

  // Dog Grooming - Medium (10-25 kg)
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'MEDIUM', amountKobo: 1600000 },
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'FULL', sizeTier: 'MEDIUM', amountKobo: 2700000 },
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'PREMIUM', sizeTier: 'MEDIUM', amountKobo: 3300000 },

  // Dog Grooming - Large (>25 kg)
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'LARGE', amountKobo: 2200000 },
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'FULL', sizeTier: 'LARGE', amountKobo: 3500000 },
  { serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'PREMIUM', sizeTier: 'LARGE', amountKobo: 4200000 },

  // Cat Grooming (no size tier; no PREMIUM per FR-009)
  { serviceType: 'GROOMING', species: 'CAT', groomingPackage: 'BASIC', sizeTier: null, amountKobo: 1500000 },
  { serviceType: 'GROOMING', species: 'CAT', groomingPackage: 'FULL', sizeTier: null, amountKobo: 2200000 },
];

export async function main() {
  console.log('Seeding baseline ServiceConfig and PriceItem records...');

  for (const config of SERVICE_CONFIGS) {
    await prisma.serviceConfig.upsert({
      where: { serviceType: config.serviceType },
      update: {
        defaultCapacity: config.defaultCapacity,
        slotTimes: config.slotTimes,
        opensAt: config.opensAt,
        closesAt: config.closesAt,
      },
      create: config,
    });
  }

  for (const spec of BASELINE_PRICE_SPECS) {
    const priceKey = derivePriceKey(spec);
    await prisma.priceItem.upsert({
      where: { priceKey },
      update: {
        serviceType: spec.serviceType,
        species: spec.species,
        groomingPackage: spec.groomingPackage,
        sizeTier: spec.sizeTier,
        amountKobo: spec.amountKobo,
        isActive: true,
      },
      create: {
        priceKey,
        serviceType: spec.serviceType,
        species: spec.species,
        groomingPackage: spec.groomingPackage,
        sizeTier: spec.sizeTier,
        amountKobo: spec.amountKobo,
        isActive: true,
      },
    });
  }

  console.log(
    `Seeded ${SERVICE_CONFIGS.length} ServiceConfig records and ${BASELINE_PRICE_SPECS.length} PriceItem records.`
  );
}

main()
  .catch((err) => {
    console.error('Database seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
