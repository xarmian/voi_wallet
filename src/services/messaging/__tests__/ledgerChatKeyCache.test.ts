import { secureStorage } from '@/platform';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';
import { SECURE_LEFTOVER_KEYS } from '@/services/wipe/allowList';
import { runWipeResets } from '@/services/wipe/gate';
import {
  forgetLedgerChatKeys,
  readLedgerChatKey,
  writeLedgerChatKey,
  hasLedgerChatKey,
} from '../ledgerChatKeyCache';

const mockItems = new Map<string, string>();
jest.mock('@/platform', () => ({
  crypto: {
    getRandomBytes: async (n: number) =>
      Uint8Array.from(require('crypto').randomBytes(n)),
  },
  secureStorage: {
    getItem: jest.fn(async (k: string) => mockItems.get(k) ?? null),
    setItem: async (k: string, v: string) => {
      mockItems.set(k, v);
    },
    deleteItem: async (k: string) => {
      mockItems.delete(k);
    },
  },
}));
const name = 'voi_ledger_chat_keys';
const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 3);
const write = (account = 'a', auth = 'b') =>
  writeLedgerChatKey(account, auth, secret);
beforeEach(() => {
  mockItems.clear();
  AppLockSignal.setUnlocked(true);
  SessionKeyVault.set('1234', 'pin');
});
afterEach(() => SessionKeyVault.clear());
it('uses a single wrapped item on the secure wipe list', async () => {
  expect(SECURE_LEFTOVER_KEYS[name]).toBeTruthy();
  await write();
  expect([...mockItems.keys()]).toEqual([name]);
  const stored = mockItems.get(name)!;
  expect(JSON.parse(stored)).toMatchObject({
    version: 2,
    deviceBound: false,
    secretSource: 'pin',
  });
  for (const format of ['base64', 'hex'] as const)
    expect(stored.includes(Buffer.from(secret).toString(format))).toBe(false);
  expect((await readLedgerChatKey('a', 'b'))?.secretKey).toEqual(secret);
  expect(await readLedgerChatKey('a', 'c')).toBeNull();
  SessionKeyVault.rotate('9999');
  expect(await readLedgerChatKey('a', 'b')).toBeNull();
});
it('serializes updates and evicts the oldest after twelve entries', async () => {
  await Promise.all(Array.from({ length: 13 }, (_, i) => write(String(i))));
  expect(mockItems.get(name)!.length).toBeLessThan(2048);
  expect(await hasLedgerChatKey('0', 'b')).toBe(false);
  expect(await hasLedgerChatKey('1', 'b')).toBe(true);
  expect(await hasLedgerChatKey('12', 'b')).toBe(true);
}, 60000);
it('forgets every signer of one account only', async () => {
  await Promise.all([
    write(),
    write('a', 'c'),
    write('b'),
    forgetLedgerChatKeys('a'),
  ]);
  expect(await hasLedgerChatKey('a', 'b')).toBe(false);
  expect(await hasLedgerChatKey('a', 'c')).toBe(false);
  expect(await hasLedgerChatKey('b', 'b')).toBe(true);
  mockItems.set(name, 'bad envelope');
  await forgetLedgerChatKeys('b');
  expect(mockItems.size).toBe(0);
}, 20000);
it('ignores reads and writes without a vault secret', async () => {
  await write();
  const before = mockItems.get(name);
  SessionKeyVault.clear();
  expect(await readLedgerChatKey('a', 'b')).toBeNull();
  await write('other');
  expect(mockItems.get(name) === before).toBe(true);
});
it('does not write across a wipe', async () => {
  jest.mocked(secureStorage.getItem).mockImplementationOnce(async () => {
    runWipeResets();
    return null;
  });
  await write();
  expect(mockItems.size).toBe(0);
});
