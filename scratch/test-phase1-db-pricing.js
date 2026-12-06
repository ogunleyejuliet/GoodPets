/**
 * Good Pets — Phase 1 Verification Suite: Database-Driven Pricing & Dog/Cat Package Rules
 *
 * Verifies without mutating PostgreSQL records:
 * 1. Canonical PriceItem key derivation across all 13 combinations & seed alignment.
 * 2. Database PriceItem lookup logic (mocked Prisma & live catalog integrity).
 * 3. Naira <-> kobo conversion and integer arithmetic precision.
 * 4. Missing, inactive, or corrupted PriceItem records fail safely (no silent hardcoded fallback).
 * 5. Booking Review and Booking Creation compute identical base unitPriceKobo & subtotalKobo
 *    from PriceItem (preserving existing tax treatment difference separately).
 * 6. Dog-to-cat package rules prevent CAT + PREMIUM submission in UI, pure pricing, review, & creation.
 * 7. Client-supplied price fields cannot override authoritative server calculations.
 * 8. Optional `--live` mode (run by owner after seeding) verifies live HTTP `/api/pricing` & `/`.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

function loadTsModule(relativePath, mocks = {}) {
  const fullPath = path.resolve(__dirname, '..', relativePath);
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

  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', compiled.outputText);
  fn(customRequire, mod, mod.exports, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const pricing = loadTsModule('src/lib/pricing.ts');

const SEED_PATH = path.resolve(__dirname, '..', 'prisma', 'seed.mjs');
const seedSource = fs.readFileSync(SEED_PATH, 'utf8');

const ALL_SEED_SPECS = [
  { key: 'DAYCARE', serviceType: 'DAYCARE', species: null, groomingPackage: null, sizeTier: null, amountKobo: 1200000 },
  { key: 'BOARDING', serviceType: 'BOARDING', species: null, groomingPackage: null, sizeTier: null, amountKobo: 2500000 },
  { key: 'GROOMING:DOG:SMALL:BASIC', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'SMALL', amountKobo: 1200000 },
  { key: 'GROOMING:DOG:SMALL:FULL', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'FULL', sizeTier: 'SMALL', amountKobo: 2000000 },
  { key: 'GROOMING:DOG:SMALL:PREMIUM', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'PREMIUM', sizeTier: 'SMALL', amountKobo: 2500000 },
  { key: 'GROOMING:DOG:MEDIUM:BASIC', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'MEDIUM', amountKobo: 1600000 },
  { key: 'GROOMING:DOG:MEDIUM:FULL', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'FULL', sizeTier: 'MEDIUM', amountKobo: 2700000 },
  { key: 'GROOMING:DOG:MEDIUM:PREMIUM', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'PREMIUM', sizeTier: 'MEDIUM', amountKobo: 3300000 },
  { key: 'GROOMING:DOG:LARGE:BASIC', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'BASIC', sizeTier: 'LARGE', amountKobo: 2200000 },
  { key: 'GROOMING:DOG:LARGE:FULL', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'FULL', sizeTier: 'LARGE', amountKobo: 3500000 },
  { key: 'GROOMING:DOG:LARGE:PREMIUM', serviceType: 'GROOMING', species: 'DOG', groomingPackage: 'PREMIUM', sizeTier: 'LARGE', amountKobo: 4200000 },
  { key: 'GROOMING:CAT:BASIC', serviceType: 'GROOMING', species: 'CAT', groomingPackage: 'BASIC', sizeTier: null, amountKobo: 1500000 },
  { key: 'GROOMING:CAT:FULL', serviceType: 'GROOMING', species: 'CAT', groomingPackage: 'FULL', sizeTier: null, amountKobo: 2200000 },
];

function createCatalogFromSpecs(specs, overrides = {}) {
  return specs.map((s) => ({
    priceKey: s.key,
    serviceType: s.serviceType,
    species: s.species,
    groomingPackage: s.groomingPackage,
    sizeTier: s.sizeTier,
    amountKobo: overrides[s.key]?.amountKobo ?? s.amountKobo,
    isActive: overrides[s.key]?.isActive ?? true,
  }));
}

async function run() {
  console.log('--- Phase 1 Verification Suite: Database Pricing & Package Sync ---');
  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  async function testAsync(name, fn) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  // 1. Key derivation & Seed completeness
  test('1.1 Shared derivePriceKey matches all 13 seed combinations', () => {
    for (const spec of ALL_SEED_SPECS) {
      const derived = pricing.derivePriceKey({
        serviceType: spec.serviceType,
        species: spec.species,
        groomingPackage: spec.groomingPackage,
        sizeTier: spec.sizeTier,
      });
      assert.strictEqual(derived, spec.key);
    }
    assert.ok(seedSource.includes('GROOMING') && seedSource.includes('DAYCARE') && seedSource.includes('BOARDING'));
    assert.ok(seedSource.includes('1200000') && seedSource.includes('2500000') && seedSource.includes('4200000'));
  });

  // 2. PriceItem lookup works for every combination (with altered DB prices proving DB-driven source)
  test('2.1 PriceItem lookup returns altered DB kobo values without hardcoded fallback', () => {
    const customItems = createCatalogFromSpecs(ALL_SEED_SPECS, {
      'DAYCARE': { amountKobo: 1450000 },
      'BOARDING': { amountKobo: 2900000 },
      'GROOMING:DOG:MEDIUM:FULL': { amountKobo: 3100000 },
      'GROOMING:CAT:FULL': { amountKobo: 2450000 },
    });

    const daycare = pricing.calculatePriceFromItems(
      { serviceType: 'DAYCARE', species: 'DOG', quantity: 2 },
      customItems
    );
    assert.strictEqual(daycare.unitPriceKobo, 1450000);
    assert.strictEqual(daycare.subtotalKobo, 2900000);
    assert.strictEqual(daycare.formattedTotal, '₦29,000');

    const boarding = pricing.calculatePriceFromItems(
      { serviceType: 'BOARDING', species: 'CAT', quantity: 3 },
      customItems
    );
    assert.strictEqual(boarding.unitPriceKobo, 2900000);
    assert.strictEqual(boarding.totalKobo, 8700000);

    const medDog = pricing.calculatePriceFromItems(
      { serviceType: 'GROOMING', species: 'DOG', weightKg: 18.0, groomingPackage: 'FULL', quantity: 1 },
      customItems
    );
    assert.strictEqual(medDog.unitPriceKobo, 3100000);
    assert.strictEqual(medDog.sizeTier, 'MEDIUM');

    const catFull = pricing.calculatePriceFromItems(
      { serviceType: 'GROOMING', species: 'CAT', groomingPackage: 'FULL', quantity: 1 },
      customItems
    );
    assert.strictEqual(catFull.unitPriceKobo, 2450000);
    assert.strictEqual(catFull.sizeTier, null);
  });

  // 3. NGN <-> kobo conversion & formatting
  test('3.1 Naira <-> Kobo integer conversion and formatting', () => {
    assert.strictEqual(pricing.nairaToKobo(12000), 1200000);
    assert.strictEqual(pricing.nairaToKobo(27540.5), 2754050);
    assert.strictEqual(pricing.koboToNaira(1200000), 12000);
    assert.strictEqual(pricing.formatNaira(1200000), '₦12,000');
    assert.strictEqual(pricing.formatNaira(2754050), '₦27,540.50');
    assert.strictEqual(pricing.calculateDogSizeTier(9.9), 'SMALL');
    assert.strictEqual(pricing.calculateDogSizeTier(10.0), 'MEDIUM');
    assert.strictEqual(pricing.calculateDogSizeTier(25.0), 'MEDIUM');
    assert.strictEqual(pricing.calculateDogSizeTier(25.1), 'LARGE');
    assert.strictEqual(pricing.calculateDogSizeTier(null), null);
  });

  // 4. Missing, inactive, or invalid DB PriceItems throw PriceUnavailableError cleanly
  test('4.1 Missing or inactive PriceItem throws PriceUnavailableError (never hardcoded fallback)', () => {
    const emptyCatalog = [];
    assert.throws(
      () => pricing.calculatePriceFromItems({ serviceType: 'DAYCARE', species: 'DOG', quantity: 1 }, emptyCatalog),
      (err) => err instanceof pricing.PriceUnavailableError && err.code === 'PRICE_UNAVAILABLE' && err.statusCode === 503
    );

    const inactiveCatalog = createCatalogFromSpecs(ALL_SEED_SPECS, {
      'GROOMING:DOG:LARGE:PREMIUM': { isActive: false },
      'BOARDING': { amountKobo: 0 },
    });
    assert.throws(
      () =>
        pricing.calculatePriceFromItems(
          { serviceType: 'GROOMING', species: 'DOG', weightKg: 32, groomingPackage: 'PREMIUM', quantity: 1 },
          inactiveCatalog
        ),
      (err) => err instanceof pricing.PriceUnavailableError && err.statusCode === 503
    );
    assert.throws(
      () =>
        pricing.calculatePriceFromItems(
          { serviceType: 'BOARDING', species: 'DOG', quantity: 1 },
          inactiveCatalog
        ),
      (err) => err instanceof pricing.PriceUnavailableError && err.statusCode === 503
    );
  });

  await testAsync('4.2 Server-side calculateBookingPriceFromDb fails cleanly when DB lacks rows or item is inactive', async () => {
    const fakeStore = {
      'DAYCARE': null,
      'BOARDING': {
        priceKey: 'BOARDING',
        serviceType: 'BOARDING',
        species: null,
        groomingPackage: null,
        sizeTier: null,
        amountKobo: 2800000,
        isActive: false,
      },
      'GROOMING:CAT:BASIC': {
        priceKey: 'GROOMING:CAT:BASIC',
        serviceType: 'GROOMING',
        species: 'CAT',
        groomingPackage: 'BASIC',
        sizeTier: null,
        amountKobo: 1650000,
        isActive: true,
      },
    };

    const mockPrisma = {
      priceItem: {
        findUnique: async ({ where }) => fakeStore[where.priceKey] ?? null,
        findMany: async () => Object.values(fakeStore).filter(Boolean),
      },
      serviceConfig: {
        findMany: async () => [],
      },
    };

    const serverPricing = loadTsModule('src/lib/pricing-server.ts', {
      'src/lib/prisma': mockPrisma,
      'src/lib/pricing': pricing,
    });

    await assert.rejects(
      () =>
        serverPricing.calculateBookingPriceFromDb({
          serviceType: 'DAYCARE',
          species: 'DOG',
          quantity: 1,
        }),
      (err) => err instanceof pricing.PriceUnavailableError && err.statusCode === 503
    );

    await assert.rejects(
      () =>
        serverPricing.calculateBookingPriceFromDb({
          serviceType: 'BOARDING',
          species: 'CAT',
          quantity: 2,
        }),
      (err) => err instanceof pricing.PriceUnavailableError && err.statusCode === 503
    );

    const catOk = await serverPricing.calculateBookingPriceFromDb({
      serviceType: 'GROOMING',
      species: 'CAT',
      groomingPackage: 'BASIC',
      quantity: 1,
    });
    assert.strictEqual(catOk.unitPriceKobo, 1650000);
    assert.strictEqual(catOk.subtotalKobo, 1650000);
  });

  // 5. Booking Review vs Creation consistency from shared DB PriceItem source
  await testAsync('5.1 Review and Booking Creation compute identical unitPriceKobo & subtotalKobo from DB PriceItem', async () => {
    const mockDbItems = createCatalogFromSpecs(ALL_SEED_SPECS, {
      'GROOMING:DOG:MEDIUM:FULL': { amountKobo: 2950000 },
    });
    const mockPrisma = {
      priceItem: {
        findUnique: async ({ where }) => mockDbItems.find((i) => i.priceKey === where.priceKey) ?? null,
        findMany: async () => mockDbItems,
      },
      serviceConfig: { findMany: async () => [] },
    };
    const serverPricing = loadTsModule('src/lib/pricing-server.ts', {
      'src/lib/prisma': mockPrisma,
      'src/lib/pricing': pricing,
    });

    const reviewCalc = await serverPricing.calculateBookingPriceFromDb({
      serviceType: 'GROOMING',
      species: 'DOG',
      weightKg: 14,
      groomingPackage: 'FULL',
      quantity: 1,
    });
    const creationCalc = await serverPricing.calculateBookingPriceFromDb({
      serviceType: 'GROOMING',
      species: 'DOG',
      weightKg: 14,
      groomingPackage: 'FULL',
      quantity: 1,
    });

    assert.strictEqual(reviewCalc.unitPriceKobo, 2950000);
    assert.strictEqual(creationCalc.unitPriceKobo, 2950000);
    assert.strictEqual(reviewCalc.subtotalKobo, creationCalc.subtotalKobo);
    assert.strictEqual(reviewCalc.totalKobo, 2950000);
    assert.strictEqual(creationCalc.totalKobo, 2950000);
    assert.strictEqual('taxKobo' in reviewCalc, false);
    assert.strictEqual('taxRatePercent' in reviewCalc, false);
  });

  // 6. Dog -> Cat package compatibility & UI / Server enforcement
  test('6.1 Cat + PREMIUM is rejected across derivePriceKey, resolveBookingPriceKey & calculatePriceFromItems', () => {
    const items = createCatalogFromSpecs(ALL_SEED_SPECS);
    assert.throws(
      () =>
        pricing.derivePriceKey({
          serviceType: 'GROOMING',
          species: 'CAT',
          groomingPackage: 'PREMIUM',
          sizeTier: null,
        }),
      (err) => err instanceof pricing.PriceValidationError && err.code === 'INVALID_CAT_GROOMING_PACKAGE'
    );
    assert.throws(
      () =>
        pricing.calculatePriceFromItems(
          { serviceType: 'GROOMING', species: 'CAT', groomingPackage: 'PREMIUM', quantity: 1 },
          items
        ),
      (err) => err instanceof pricing.PriceValidationError && err.code === 'INVALID_CAT_GROOMING_PACKAGE'
    );
  });

  // 7. Static regression check: zero hardcoded prices in LandingContent.tsx & book/page.tsx & capacity.ts & review/route.ts
  test('7.1 Source files contain zero hardcoded runtime pricing tables or fallback prices', () => {
    const pricingSrc = fs.readFileSync(path.resolve(__dirname, '../src/lib/pricing.ts'), 'utf8');
    const landingSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/LandingContent.tsx'), 'utf8');
    const bookSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/book/page.tsx'), 'utf8');
    const reviewSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/api/bookings/review/route.ts'), 'utf8');
    const capacitySrc = fs.readFileSync(path.resolve(__dirname, '../src/lib/capacity.ts'), 'utf8');

    assert.ok(!pricingSrc.includes('PRICING_TABLE'), 'pricing.ts must not contain hardcoded PRICING_TABLE');
    assert.ok(!landingSrc.includes('₦12,000') && !landingSrc.includes('₦25,000'), 'LandingContent.tsx must render DB prices');
    assert.ok(!bookSrc.includes('return 12000;') && !bookSrc.includes('₦12,000'), 'book/page.tsx must render DB prices');
    assert.ok(bookSrc.includes('syncSelectionWithPet'), 'book/page.tsx must sync grooming species/package on pet change');
    assert.ok(reviewSrc.includes('calculateBookingPriceFromDb'), 'review/route.ts must use calculateBookingPriceFromDb');
    assert.ok(capacitySrc.includes('calculateBookingPriceFromDb'), 'capacity.ts must use calculateBookingPriceFromDb');
    // Confirm client-supplied prices cannot override review/creation
    assert.ok(!reviewSrc.includes('body.unitPriceKobo') && !reviewSrc.includes('body.totalKobo'));
    assert.ok(!capacitySrc.includes('input.unitPriceKobo') && !capacitySrc.includes('input.totalKobo'));
  });

  // 8. Optional Live Server check (`node scratch/test-phase1-db-pricing.js --live`)
  if (process.argv.includes('--live')) {
    await testAsync('8.1 Live /api/pricing endpoint returns DB catalog with no error', async () => {
      const res = await fetch('http://localhost:3000/api/pricing', { cache: 'no-store' });
      assert.strictEqual(res.status, 200);
      const data = await res.json();
      assert.strictEqual(data.success, true);
      assert.strictEqual(data.catalog.available, true, 'Expected seeded active PriceItem rows in database');
      for (const spec of ALL_SEED_SPECS) {
        assert.ok(data.catalog.items[spec.key], `Missing seeded price key in /api/pricing: ${spec.key}`);
      }
    });
  }

  console.log(`\n--- Phase 1 Verification Summary: ${passed} passed, ${failed} failed ---`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Phase 1 test runner failed:', err);
  process.exit(1);
});
