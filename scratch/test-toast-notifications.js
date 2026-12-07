const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const ReactDOMServer = require('react-dom/server');

function loadTsxModule(relativePath, mocks = {}) {
  const fullPath = path.resolve(__dirname, '..', relativePath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: fullPath,
  });

  const mod = { exports: {} };
  const customRequire = (specifier) => {
    if (mocks[specifier]) return mocks[specifier];
    if (specifier.startsWith('@/')) {
      const target = specifier.replace(/^@\//, 'src/');
      if (mocks[target]) return mocks[target];
    }
    if (specifier.startsWith('./') && specifier.endsWith('ToastProvider')) {
      return loadTsxModule('src/app/ToastProvider.tsx', mocks);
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

async function runSuite() {
  console.log('--- Floating Snackbar / Toast Notification Verification Suite ---');
  let passed = 0;
  let failed = 0;

  async function testCase(name, fn) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      failed++;
    }
  }

  const nextLinkMock = {
    __esModule: true,
    default: (props) =>
      React.createElement('a', { href: props.href, className: props.className }, props.children),
  };

  const toastMod = loadTsxModule('src/app/ToastProvider.tsx', {
    'next/link': nextLinkMock,
  });
  const ToastProvider = toastMod.default;
  const useToast = toastMod.useToast;

  await testCase('1.1 Root ToastProvider renders cleanly with zero layout banners on idle state', async () => {
    function Consumer() {
      const { showToast, dismissToast } = useToast();
      assert.strictEqual(typeof showToast, 'function');
      assert.strictEqual(typeof dismissToast, 'function');
      return React.createElement('div', null, 'Page content');
    }

    const html = ReactDOMServer.renderToString(
      React.createElement(ToastProvider, null, React.createElement(Consumer))
    );
    assert.ok(html.includes('Page content'));
    assert.ok(!html.includes('aria-label="Notifications"'));
  });

  await testCase('1.2 Standalone useToast fallback outside ToastProvider is safe and returns empty id', async () => {
    let capturedId = null;
    function StandaloneConsumer() {
      const { showToast, dismissToast } = useToast();
      capturedId = showToast('   ');
      dismissToast('nonexistent');
      return React.createElement('span', null, 'Standalone');
    }

    const html = ReactDOMServer.renderToString(React.createElement(StandaloneConsumer));
    assert.ok(html.includes('Standalone'));
    assert.strictEqual(capturedId, '');
  });

  await testCase('2.1 RootLayout wraps app in ToastProvider and ToastProvider uses M3 snackbar tokens', async () => {
    const layoutSrc = fs.readFileSync(path.resolve(__dirname, '..', 'src/app/layout.tsx'), 'utf8');
    const toastSrc = fs.readFileSync(path.resolve(__dirname, '..', 'src/app/ToastProvider.tsx'), 'utf8');

    assert.ok(layoutSrc.includes('ToastProvider'));
    assert.ok(layoutSrc.includes('<ToastProvider>{children}</ToastProvider>'));
    assert.ok(toastSrc.includes('bg-inverse-surface'));
    assert.ok(toastSrc.includes('text-inverse-on-surface'));
    assert.ok(toastSrc.includes('fixed bottom-5'));
    assert.ok(toastSrc.includes('aria-label="Dismiss notification"'));
    assert.ok(toastSrc.includes('onMouseEnter={pauseTimer}'));
  });

  await testCase('3.1 All transient success/status notifications across Pets, Profile, Dashboard, Auth, Verify, and Book use showToast and remove inline banners', async () => {
    const files = [
      'src/app/dashboard/pets/PetsManager.tsx',
      'src/app/dashboard/profile/ProfileForm.tsx',
      'src/app/dashboard/DashboardShell.tsx',
      'src/app/auth/page.tsx',
      'src/app/auth/verify/page.tsx',
      'src/app/book/page.tsx',
    ];

    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      assert.ok(src.includes('useToast'), `${rel} must import useToast`);
      assert.ok(src.includes('showToast('), `${rel} must trigger showToast()`);
    }

    const petsSrc = fs.readFileSync(
      path.resolve(__dirname, '..', 'src/app/dashboard/pets/PetsManager.tsx'),
      'utf8'
    );
    assert.ok(petsSrc.includes("label: 'Undo'"));
    assert.ok(!petsSrc.includes('bg-success-container'));

    const profileSrc = fs.readFileSync(
      path.resolve(__dirname, '..', 'src/app/dashboard/profile/ProfileForm.tsx'),
      'utf8'
    );
    assert.ok(!profileSrc.includes('bg-success-container'));

    const shellSrc = fs.readFileSync(
      path.resolve(__dirname, '..', 'src/app/dashboard/DashboardShell.tsx'),
      'utf8'
    );
    assert.ok(!shellSrc.includes('sessionNotice'));

    const verifySrc = fs.readFileSync(
      path.resolve(__dirname, '..', 'src/app/auth/verify/page.tsx'),
      'utf8'
    );
    assert.ok(verifySrc.includes('resendNotice'));
    assert.ok(!verifySrc.includes('{resendNotice &&'));
  });

  console.log(`\n--- Toast Verification Summary: ${passed} passed, ${failed} failed ---`);
  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Toast verification crashed:', err);
  process.exit(1);
});
