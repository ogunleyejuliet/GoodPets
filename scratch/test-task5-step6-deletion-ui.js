const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

console.log('=== GoodPets Task 5 Step 6 — Customer Account Deletion UI Tests ===\n');

const ROOT = path.resolve(__dirname, '..');
const cache = new Map();

function loadTsModule(relPath) {
  const fullPath = path.resolve(ROOT, relPath);
  if (cache.has(fullPath)) {
    return cache.get(fullPath);
  }

  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
      resolveJsonModule: true,
    },
  });

  const mod = new Module(fullPath, module);
  mod.filename = fullPath;
  mod.paths = Module._nodeModulePaths(path.dirname(fullPath));

  const originalRequire = mod.require.bind(mod);
  mod.require = (request) => {
    if (request.startsWith('@/')) {
      const mappedRel = path.join('src', request.slice(2));
      for (const suffix of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
        const candidate = path.resolve(ROOT, mappedRel + suffix);
        if (fs.existsSync(candidate)) {
          return loadTsModule(path.relative(ROOT, candidate));
        }
      }
      throw new Error(`Cannot resolve alias import: ${request}`);
    }
    return originalRequire(request);
  };

  mod._compile(transpiled.outputText, fullPath);
  cache.set(fullPath, mod.exports);
  return mod.exports;
}

const helpers = loadTsModule('src/lib/account-deletion-ui.ts');
const sectionModule = loadTsModule('src/app/dashboard/profile/AccountDeletionSection.tsx');
const AccountDeletionSection = sectionModule.default;
const AccountDeletionInfoContent = sectionModule.AccountDeletionInfoContent;
const AccountDeletionSuccessContent = sectionModule.AccountDeletionSuccessContent;

const profileFormSource = fs.readFileSync(
  path.resolve(ROOT, 'src/app/dashboard/profile/ProfileForm.tsx'),
  'utf8'
);
const profilePageSource = fs.readFileSync(
  path.resolve(ROOT, 'src/app/dashboard/profile/page.tsx'),
  'utf8'
);
const sectionSource = fs.readFileSync(
  path.resolve(ROOT, 'src/app/dashboard/profile/AccountDeletionSection.tsx'),
  'utf8'
);
const shellSource = fs.readFileSync(
  path.resolve(ROOT, 'src/app/dashboard/DashboardShell.tsx'),
  'utf8'
);

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`FAIL ${name}`);
    console.error(`     ${error.message}`);
  }
}

function validInput(overrides = {}) {
  return {
    currentPassword: 'correct horse battery staple',
    confirmation: 'DELETE',
    acknowledged: true,
    ...overrides,
  };
}

test('profile page shows only the compact Delete profile entry point', () => {
  assert.match(profileFormSource, /import AccountDeletionSection from '\.\/AccountDeletionSection';/);
  assert.match(profileFormSource, /<AccountDeletionSection \/>/);
  assert.match(
    profilePageSource,
    /if \(user\.role !== 'CUSTOMER'\) \{\s*return null;\s*\}/s
  );

  const markup = renderToStaticMarkup(React.createElement(AccountDeletionSection));
  assert.match(markup, /Delete profile/);
  assert.match(markup, /Close your Good Pets account and schedule deletion/);
  assert.equal((markup.match(/<button/g) || []).length, 1);
  assert.doesNotMatch(markup, /Before you delete your account/);
  assert.doesNotMatch(markup, /Current password/);
  assert.doesNotMatch(markup, /Type DELETE to confirm/);
  assert.doesNotMatch(markup, /cannot be cancelled once submitted/);
});

test('first dialog screen contains the approved warning content', () => {
  const markup = renderToStaticMarkup(React.createElement(AccountDeletionInfoContent));
  assert.match(markup, /account is locked immediately/i);
  assert.match(markup, /signed out and all active sessions are revoked/i);
  assert.match(markup, /scheduled 30 days after the request/i);
  assert.match(markup, /cannot cancel or reverse the request/i);
  assert.match(markup, /booking, payment and operational records may be retained/i);
  assert.match(markup, /retention matrix is still being completed/i);
  assert.match(markup, /not every record or trace of personal information is guaranteed to be erased/i);
  assert.doesNotMatch(markup, /<input|<form/i);
});

test('dialog exposes both screens and their actions', () => {
  assert.match(sectionSource, /'Before you delete your account'/);
  assert.match(sectionSource, /'Confirm account deletion'/);
  assert.match(sectionSource, />\s*Go back\s*</);
  assert.match(sectionSource, />\s*Continue\s*</);
  assert.match(sectionSource, />\s*Back\s*</);
  assert.match(sectionSource, /Delete my account/);
  assert.match(sectionSource, /onClick=\{goToConfirmation\}/);
  assert.match(sectionSource, /onClick=\{goToInformation\}/);
});

test('dialog is accessibly labelled, focus-managed and keyboard trapped', () => {
  assert.match(sectionSource, /role="dialog"/);
  assert.match(sectionSource, /aria-modal="true"/);
  assert.match(sectionSource, /aria-labelledby="account-deletion-dialog-title"/);
  assert.match(sectionSource, /aria-describedby="account-deletion-dialog-description"/);
  assert.match(sectionSource, /event\.key === 'Escape'/);
  assert.match(sectionSource, /event\.key !== 'Tab'/);
  assert.match(sectionSource, /if \(focusable\.length === 0\)/);
  assert.match(
    sectionSource,
    /stage === 'info'[\s\S]{0,120}dialogTitleRef\.current\?\.focus\(\)/
  );
  assert.match(
    sectionSource,
    /stage === 'confirm'[\s\S]{0,120}passwordRef\.current\?\.focus\(\)/
  );
  assert.match(sectionSource, /if \(submittingRef\.current\) return;/);
});

test('back action preserves the confirmation form state', () => {
  const match = sectionSource.match(
    /const goToInformation = \(\) => \{([\s\S]*?)\n  \};/
  );
  assert.ok(match, 'goToInformation function should exist');
  assert.match(match[1], /setStage\('info'\)/);
  assert.doesNotMatch(match[1], /setCurrentPassword|setConfirmation|setAcknowledged/);
});

test('typing or checking confirmation never submits automatically', () => {
  const confirmationBlock = sectionSource.match(
    /id="account-deletion-confirmation"[\s\S]*?aria-invalid/
  );
  const acknowledgementBlock = sectionSource.match(
    /id="account-deletion-acknowledgement"[\s\S]*?aria-invalid/
  );
  assert.ok(confirmationBlock);
  assert.ok(acknowledgementBlock);
  assert.doesNotMatch(confirmationBlock[0], /handleSubmit/);
  assert.doesNotMatch(acknowledgementBlock[0], /handleSubmit/);
  assert.match(sectionSource, /if \(event\.key === 'Enter' && !\(event\.target instanceof HTMLButtonElement\)\)/);
  assert.match(sectionSource, /event\.preventDefault\(\)/);
});

test('form rejects an empty password', () => {
  const result = helpers.validateAccountDeletionForm(validInput({ currentPassword: '' }));
  assert.equal(result.ok, false);
  assert.match(result.errors.currentPassword, /required/i);
  assert.equal(result.payload, undefined);
});

test('form rejects a lowercase or misspelled confirmation', () => {
  for (const confirmation of ['delete', 'Delete', 'DELET', 'DELETE NOW', '']) {
    const result = helpers.validateAccountDeletionForm(validInput({ confirmation }));
    assert.equal(result.ok, false, `confirmation "${confirmation}" should fail`);
    assert.ok(result.errors.confirmation);
  }
});

test('form accepts exactly DELETE and an explicit acknowledgement', () => {
  const result = helpers.validateAccountDeletionForm(validInput());
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(Object.keys(result.payload).sort(), ['confirmation', 'currentPassword']);
  assert.equal(result.payload.confirmation, 'DELETE');
  assert.equal(result.payload.currentPassword, 'correct horse battery staple');
});

test('form trims the same way as the server validation schema', () => {
  const result = helpers.validateAccountDeletionForm(
    validInput({ currentPassword: '  spaced password  ', confirmation: '  DELETE  ' })
  );
  assert.equal(result.ok, true);
  assert.equal(result.payload.currentPassword, 'spaced password');
  assert.equal(result.payload.confirmation, 'DELETE');
});

test('form requires the acknowledgement before submission', () => {
  const result = helpers.validateAccountDeletionForm(validInput({ acknowledged: false }));
  assert.equal(result.ok, false);
  assert.match(result.errors.acknowledgement, /cannot be cancelled/i);
});

test('form rejects a password over 128 characters', () => {
  const result = helpers.validateAccountDeletionForm(
    validInput({ currentPassword: 'a'.repeat(129) })
  );
  assert.equal(result.ok, false);
  assert.match(result.errors.currentPassword, /128/);
});

test('endpoint call uses only currentPassword and confirmation', () => {
  assert.match(sectionSource, /fetch\('\/api\/profile\/delete'/);
  assert.match(sectionSource, /method: 'POST'/);
  assert.match(sectionSource, /body: JSON\.stringify\(validation\.payload\)/);
  const result = helpers.validateAccountDeletionForm(validInput());
  assert.equal('acknowledged' in result.payload, false);
  assert.equal('email' in result.payload, false);
  assert.equal('role' in result.payload, false);
});

test('duplicate submissions are blocked by state and a synchronous ref guard', () => {
  assert.match(sectionSource, /const submittingRef = useRef\(false\)/);
  assert.match(sectionSource, /if \(submittingRef\.current \|\| stage === 'success'\)/);
  assert.match(sectionSource, /submittingRef\.current = true/);
  assert.match(sectionSource, /disabled=\{submitting\}/);
});

test('safe API error messages cover validation, auth, rate limit and server errors', () => {
  assert.match(
    helpers.getAccountDeletionRequestErrorMessage(400, {}),
    /password and type DELETE exactly/i
  );
  assert.match(
    helpers.getAccountDeletionRequestErrorMessage(401, { error: 'raw internal' }),
    /session has expired/i
  );
  assert.match(
    helpers.getAccountDeletionRequestErrorMessage(403, {
      error: 'Current password is incorrect.',
    }),
    /Current password is incorrect\./
  );
  assert.match(
    helpers.getAccountDeletionRequestErrorMessage(429, {}, '120'),
    /about 2 minutes/
  );
  assert.match(
    helpers.getAccountDeletionRequestErrorMessage(503, {}),
    /temporarily unavailable/i
  );
  assert.doesNotMatch(
    helpers.getAccountDeletionRequestErrorMessage(500, {
      error: 'Error: secret stack at /srv/app/account-deletion.ts:1:1',
    }),
    /stack|secret|\/srv/
  );
});

test('success state displays scheduled purge time in Africa/Lagos', () => {
  const markup = renderToStaticMarkup(
    React.createElement(AccountDeletionSuccessContent, {
      scheduledPurgeAt: '2026-12-08T12:00:00.000Z',
    })
  );
  assert.match(markup, /Your account is locked/);
  assert.match(markup, /8 December 2026 at 13:00 \(Africa\/Lagos\)/);
  assert.match(markup, /signed out/);
  assert.match(markup, /cannot be cancelled or reversed/);
  assert.match(markup, /records may be retained/i);
});

test('success state never navigates or refreshes the page', () => {
  assert.doesNotMatch(
    sectionSource,
    /useRouter|router\.(push|replace|refresh)|window\.location|location\.reload/
  );
  assert.match(sectionSource, /setStage\('success'\)/);
  assert.match(shellSource, /ACCOUNT_DELETION_LOCK_EVENT/);
  assert.match(
    shellSource,
    /if \(checkingSessionRef\.current \|\| accountDeletionLockedRef\.current\) return;/
  );
  assert.match(shellSource, /accountDeletionLockedRef\.current = true/);
});

test('the interface does not offer cancellation or restoration actions', () => {
  assert.doesNotMatch(
    sectionSource,
    />\s*(Cancel deletion|Cancel account deletion|Restore account|Restore my account)\s*</i
  );
  assert.doesNotMatch(sectionSource, /api\/profile\/restore|api\/profile\/cancel/i);
  const initialMarkup = renderToStaticMarkup(React.createElement(AccountDeletionSection));
  assert.doesNotMatch(initialMarkup, /<button[^>]*>[^<]*(Cancel|Restore)/i);
  const successMarkup = renderToStaticMarkup(
    React.createElement(AccountDeletionSuccessContent, {
      scheduledPurgeAt: '2026-12-08T12:00:00.000Z',
    })
  );
  assert.doesNotMatch(successMarkup, /<button|<a /i);
});

test('missing or invalid scheduled dates fall back without inventing a date', () => {
  assert.equal(helpers.formatScheduledPurgeAt(null), null);
  assert.equal(helpers.formatScheduledPurgeAt('not-a-date'), null);
  const markup = renderToStaticMarkup(
    React.createElement(AccountDeletionSuccessContent, { scheduledPurgeAt: 'invalid' })
  );
  assert.match(markup, /scheduled date was not returned/i);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`\n${failure.name}\n${failure.error.stack}`);
  }
  process.exitCode = 1;
}
