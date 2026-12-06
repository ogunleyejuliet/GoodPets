import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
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
    out[key] = val;
  }
  return out;
}

function loadTsModule(relativePath, mocks = {}) {
  const fullPath = path.resolve(process.cwd(), relativePath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: fullPath,
  });
  const mod = { exports: {} };
  const customRequire = (specifier) => {
    if (mocks[specifier]) return { __esModule: true, default: mocks[specifier], ...mocks[specifier] };
    if (specifier.startsWith('@/')) {
      const target = specifier.replace(/^@\//, 'src/');
      if (mocks[target]) return { __esModule: true, default: mocks[target], ...mocks[target] };
      return loadTsModule(`${target}.ts`, mocks);
    }
    return require(specifier);
  };
  new Function('require', 'module', 'exports', '__filename', '__dirname', compiled.outputText)(
    customRequire,
    mod,
    mod.exports,
    fullPath,
    path.dirname(fullPath)
  );
  return mod.exports;
}

const envBase = parseEnvFile(path.resolve(process.cwd(), '.env'));
const envLocal = parseEnvFile(path.resolve(process.cwd(), '.env.local'));
const effectiveDbUrl = envLocal.DATABASE_URL || envBase.DATABASE_URL || process.env.DATABASE_URL;
if (effectiveDbUrl) process.env.DATABASE_URL = effectiveDbUrl;

const prisma = new PrismaClient();
try {
  const activeDb = await prisma.$queryRawUnsafe('SELECT current_database() AS db, inet_server_port() AS port');
  const counts = {
    users: await prisma.user.count(),
    pets: await prisma.pet.count(),
    bookings: await prisma.booking.count(),
    payments: await prisma.payment.count(),
    capacityUnits: await prisma.capacityUnit.count(),
    priceItems: await prisma.priceItem.count(),
    serviceConfigs: await prisma.serviceConfig.count(),
    emailLogs: await prisma.emailLog.count(),
  };

  const dupKeys = await prisma.$queryRawUnsafe(
    'SELECT "priceKey", COUNT(*)::int AS cnt FROM "PriceItem" GROUP BY "priceKey" HAVING COUNT(*) > 1'
  );
  const priceItems = await prisma.priceItem.findMany({
    orderBy: [{ serviceType: 'asc' }, { priceKey: 'asc' }],
    select: {
      priceKey: true,
      serviceType: true,
      species: true,
      groomingPackage: true,
      sizeTier: true,
      amountKobo: true,
      isActive: true,
    },
  });
  const serviceConfigs = await prisma.serviceConfig.findMany({
    orderBy: { serviceType: 'asc' },
    select: {
      serviceType: true,
      defaultCapacity: true,
      slotTimes: true,
      opensAt: true,
      closesAt: true,
    },
  });

  const pricing = loadTsModule('src/lib/pricing.ts');
  const serverPricing = loadTsModule('src/lib/pricing-server.ts', {
    'src/lib/prisma': prisma,
    'src/lib/pricing': pricing,
  });

  // Validate canonical derivePriceKey match on every DB row
  for (const row of priceItems) {
    const derived = pricing.derivePriceKey(row);
    if (derived !== row.priceKey) {
      throw new Error(`Key mismatch for DB row: ${row.priceKey} !== ${derived}`);
    }
    if (!Number.isInteger(row.amountKobo) || row.amountKobo <= 0 || !row.isActive) {
      throw new Error(`Invalid/inactive row: ${JSON.stringify(row)}`);
    }
  }

  // Verify end-to-end consistency using real seeded DB rows via serverPricing (zero writes)
  const catalog = await serverPricing.getDatabasePricingCatalog();
  const catalogKeysCount = Object.keys(catalog.items).length;

  const reviewMedDog = await serverPricing.calculateBookingPriceFromDb({
    serviceType: 'GROOMING',
    species: 'DOG',
    weightKg: 14,
    groomingPackage: 'FULL',
    quantity: 1,
  });
  const daycare3Days = await serverPricing.calculateBookingPriceFromDb({
    serviceType: 'DAYCARE',
    species: 'DOG',
    quantity: 3,
  });
  const boarding5Nights = await serverPricing.calculateBookingPriceFromDb({
    serviceType: 'BOARDING',
    species: 'CAT',
    quantity: 5,
  });
  const catBasic = await serverPricing.calculateBookingPriceFromDb({
    serviceType: 'GROOMING',
    species: 'CAT',
    groomingPackage: 'BASIC',
    quantity: 1,
  });

  console.log('ACTIVE_DB_CONNECTION:', JSON.stringify(activeDb));
  console.log('POST_SEED_COUNTS:', JSON.stringify(counts));
  console.log('DUPLICATE_PRICE_KEYS:', JSON.stringify(dupKeys));
  console.log('SERVICE_CONFIGS:', JSON.stringify(serviceConfigs));
  console.log('PRICE_ITEMS:', JSON.stringify(priceItems));
  console.log('DB_CATALOG_ACTIVE_COUNT:', catalogKeysCount);
  console.log('CONSISTENCY_SAMPLES:', JSON.stringify({
    reviewMedDog: { key: reviewMedDog.priceKey, unit: reviewMedDog.unitPriceKobo, total: reviewMedDog.totalKobo, formatted: reviewMedDog.formattedTotal },
    daycare3Days: { key: daycare3Days.priceKey, unit: daycare3Days.unitPriceKobo, total: daycare3Days.totalKobo, formatted: daycare3Days.formattedTotal },
    boarding5Nights: { key: boarding5Nights.priceKey, unit: boarding5Nights.unitPriceKobo, total: boarding5Nights.totalKobo, formatted: boarding5Nights.formattedTotal },
    catBasic: { key: catBasic.priceKey, unit: catBasic.unitPriceKobo, total: catBasic.totalKobo, formatted: catBasic.formattedTotal },
  }));
} finally {
  await prisma.$disconnect();
}
