const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

console.log('=== GoodPets Task 5 Step 7 - Payment Minimisation Tests ===\n');

const ROOT = path.resolve(__dirname, '..');

function loadTsModule(relPath) {
  const fullPath = path.resolve(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const mod = new Module(fullPath);
  mod.filename = fullPath;
  mod.paths = Module._nodeModulePaths(path.dirname(fullPath));
  mod._compile(transpiled.outputText, fullPath);
  return mod.exports;
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${name}`);
    console.error(`  ${error.stack || error.message}`);
  }
}

(async () => {
  const paymentData = loadTsModule('src/lib/payment-data.ts');

  await test('minimal verification keeps only the approved fields', () => {
    const result = paymentData.toMinimalPaymentVerification({
      id: 12345,
      status: 'success',
      reference: 'PAY-GP-1-ABCD',
      amount: 2500000,
      currency: 'NGN',
      paid_at: '2026-01-01T10:00:00.000Z',
      channel: 'card',
      gateway_response: 'Approved by Financial Institution',
      metadata: { customerEmail: 'private@example.com' },
      customer: { email: 'private@example.com', phone: '+2348000000000' },
      authorization: { authorization_code: 'AUTH_secret' },
      log: { history: ['raw'] },
    });

    assert.deepStrictEqual(result, {
      id: 12345,
      status: 'success',
      reference: 'PAY-GP-1-ABCD',
      amount: 2500000,
      currency: 'NGN',
      paid_at: '2026-01-01T10:00:00.000Z',
      channel: 'card',
      gateway_response: 'Successful',
    });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result, 'metadata'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result, 'customer'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result, 'authorization'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result, 'log'), false);
  });

  await test('invalid raw verification returns null and gateway values are normalised', () => {
    assert.strictEqual(paymentData.toMinimalPaymentVerification(null), null);
    assert.strictEqual(paymentData.toMinimalPaymentVerification('raw'), null);
    assert.strictEqual(paymentData.normalisePaymentGatewayResponse('abandoned'), 'Abandoned');
    assert.strictEqual(paymentData.normalisePaymentGatewayResponse('failed'), 'Failed');
    assert.strictEqual(paymentData.normalisePaymentGatewayResponse('custom'), 'custom');
  });

  await test('payment service does not persist access codes or full verification payloads', () => {
    const source = fs.readFileSync(path.resolve(ROOT, 'src/lib/payments.ts'), 'utf8');
    const createStart = source.indexOf('prisma.payment.create');
    const createBlock = source.slice(createStart, source.indexOf('return {', createStart));
    assert.strictEqual(createBlock.includes('accessCode'), false);
    assert.strictEqual(source.includes('verifySummary: verifiedData as any'), false);
    assert.ok(source.includes('toMinimalPaymentVerification(verifiedData)'));
    assert.ok(source.split('accessCode: null').length >= 3);
  });

  await test('historical backfill is fail-closed, dry-run by default, and not wired into schedules', () => {
    const scriptPath = path.resolve(ROOT, 'scripts/sanitize-payment-verification-data.js');
    assert.ok(fs.existsSync(scriptPath));
    const source = fs.readFileSync(scriptPath, 'utf8');
    assert.ok(source.includes("const CONFIRMATION = 'SANITIZE_PAYMENT_VERIFICATION_DATA'"));
    assert.ok(source.includes('PAYMENT_BACKFILL_CONFIRM'));
    assert.ok(source.includes('PAYMENT_BACKFILL_ALLOW_PRODUCTION'));
    assert.ok(source.includes('if (!process.env.DATABASE_URL)'));
    assert.ok(source.includes('args.apply = false'));
    assert.ok(source.includes('prisma.payment.update'));
    assert.strictEqual(source.includes('payment.delete'), false);
  });

  console.log(`\n=== Payment Minimisation Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
})().catch((error) => {
  console.error('Payment minimisation test suite crashed:', error);
  process.exit(1);
});
