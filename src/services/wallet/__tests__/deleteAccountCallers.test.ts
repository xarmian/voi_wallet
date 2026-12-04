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
// population so a new service delete caller must be a reviewed addition.
it('keeps service delete callers within the reviewed population', () => {
  const callers = sources(root)
    .filter((file) => {
      const receiver =
        path.relative(root, file) === 'services/wallet/index.ts'
          ? '(?:MultiAccountWalletService|this)'
          : 'MultiAccountWalletService';
      // Fresh regex per file avoids carrying lastIndex across source files.
      const pattern = new RegExp(
        `\\b${receiver}\\s*\\.\\s*deleteAccount\\s*\\(`
      );
      return pattern.test(fs.readFileSync(file, 'utf8'));
    })
    .map((file) => path.relative(root, file))
    .sort();
  expect(callers).toEqual([
    'screens/account/AccountImportPreviewScreen.tsx',
    'screens/onboarding/SecuritySetupScreen.tsx',
    'services/wallet/index.ts',
    'store/walletStore.ts',
  ]);
});
