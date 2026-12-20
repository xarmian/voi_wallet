import fs from 'fs';
import path from 'path';
const root = path.resolve(__dirname, '../../..');
function sources(dir: string, tests = false): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return !tests && entry.name === '__tests__' ? [] : sources(file, tests);
    return /\.[jt]sx?$/.test(entry.name) &&
      (tests || !entry.name.includes('.test.'))
      ? [file]
      : [];
  });
}
const files = sources(root).map((file) => ({
  name: path.relative(root, file),
  source: fs.readFileSync(file, 'utf8'),
}));
it.each([
  [
    'signAuthRequest',
    ['services/ledger/algorand.ts', 'services/secure/keyManager.ts'],
  ],
  [
    'signLedgerChatAuth',
    ['services/messaging/ledgerChatKey.ts', 'services/secure/keyManager.ts'],
  ],
  [
    'requestLedgerChatKey',
    ['services/messaging/index.ts', 'services/messaging/ledgerChatKey.ts'],
  ],
  [
    'unlockLedgerChatKey',
    ['screens/social/useMessagingSigner.ts', 'services/messaging/index.ts'],
  ],
  [
    'forgetAllLedgerChatKeys',
    [
      'services/messaging/ledgerChatKeyCache.ts',
      'services/secure/AccountSecureStorage.ts',
    ],
  ],
  ['voi-wallet:chat-key', ['services/messaging/ledgerChatKey.ts']],
  ['Ledger Not Supported', []],
  ['Encrypted messaging is not available for Ledger accounts', []],
] as const)('limits %s to its intended callers', (term, allowed) => {
  expect(
    files
      .filter((f) => f.source.includes(term))
      .map((f) => f.name)
      .sort()
  ).toEqual(allowed);
});
it('keeps the device option out of getKeyRing', () => {
  const messaging = files.find(
    (f) => f.name === 'services/messaging/index.ts'
  )!;
  const signature = messaging.source.match(/async\s+getKeyRing\s*\([^)]*\)/);
  expect(signature).not.toBeNull();
  expect(signature![0]).not.toMatch(/\bdevice\b/);
});
it('keeps the auth exchange out of WalletConnect', () => {
  const hits = sources(path.join(root, 'services/walletconnect'), true).filter(
    (file) =>
      /ledgerChatKey|authRequest|signLedgerChatAuth|signAuthRequest/.test(
        fs.readFileSync(file, 'utf8')
      )
  );
  expect(hits).toEqual([]);
});
