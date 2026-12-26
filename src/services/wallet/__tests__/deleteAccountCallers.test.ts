import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '../../..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === 'dev' || entry.name === '__tests__'
        ? []
        : sources(file);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [file]
      : [];
  });
}

// Every caller gets the FALCON chain check from the service itself. Pin the
// population, call site by call site, so a new service delete caller (or a
// second call in a file already listed) must be a reviewed addition.
it('keeps service delete call sites within the reviewed population', () => {
  const counts: Record<string, number> = {};
  for (const file of sources(root)) {
    const rel = path.relative(root, file);
    const receiver =
      rel === 'services/wallet/index.ts'
        ? '(?:MultiAccountWalletService|this)'
        : 'MultiAccountWalletService';
    const matches = fs
      .readFileSync(file, 'utf8')
      .match(new RegExp(`\\b${receiver}\\s*\\.\\s*deleteAccount\\s*\\(`, 'g'));
    if (matches) counts[rel] = matches.length;
  }
  expect(counts).toEqual({
    'screens/account/AccountImportPreviewScreen.tsx': 1,
    'screens/onboarding/SecuritySetupScreen.tsx': 1,
    // A watch or airgap record replaced by the account's own key, keyless only.
    'screens/remoteSigner/ImportFromOnlineWalletScreen.tsx': 1,
    'services/wallet/index.ts': 1,
    'store/walletStore.ts': 1,
  });
});

// The scan above matches the service by name, so an aliased import would hide
// its calls. Keep the service imported under its own name.
it('imports the wallet service only under its own name', () => {
  const aliased = sources(root)
    .filter((file) =>
      /\bMultiAccountWalletService\s+as\s+\w/.test(
        fs.readFileSync(file, 'utf8')
      )
    )
    .map((file) => path.relative(root, file));
  expect(aliased).toEqual([]);
});
