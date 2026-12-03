// A boot reconcile asked to drop completed creations removes the journal entry
// of an id whose secret is present and owned by a blob account. Every other
// classification, and a report-only pass, is unchanged. Real
// AccountSecureStorage and reconcile; platform storage and the wallet blob are
// mocked.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();
const mockBlobRead = jest.fn();
const mockPrune = jest.fn();

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  return {
    crypto: {
      getRandomBytes: async (n: number) =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string) =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        mockSecure.set(key, value);
      }),
      deleteItem: jest.fn(async (key: string) => {
        mockSecure.delete(key);
      }),
    },
    storage: {
      getItem: jest.fn(async (key: string) => mockKv.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        mockKv.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        mockKv.delete(key);
      }),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach((key) => mockKv.delete(key));
      }),
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'task634-device' },
  };
});

jest.mock('../index', () => ({
  MultiAccountWalletService: {
    getBlobAccountIdsStrict: (...args: unknown[]) => mockBlobRead(...args),
    pruneStandardAccounts: (...args: unknown[]) => mockPrune(...args),
  },
}));

// Load the real storage primitive without evaluating unrelated secure-service
// exports that import the native-backed wallet store through the barrel.
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: require('@/services/secure/AccountSecureStorage')
    .AccountSecureStorage,
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { reconcileCrossStoreHalfState } from '../crossStoreReconcile';

const JOURNAL_KEY = 'voi_pending_account_creates';
const MARKER_KEY = 'voi_reconcile_recovery_required';
const SECRET = (id: string) => `voi_account_secret_${id}`;

function makeAccount(id: string) {
  const kp = algosdk.generateAccount();
  const address = kp.addr.toString();
  const publicKey = Buffer.from(
    algosdk.decodeAddress(address).publicKey
  ).toString('hex');
  const now = new Date().toISOString();
  const meta = {
    id,
    address,
    publicKey,
    type: 'standard',
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: now,
    importedAt: now,
    lastUsed: now,
    mnemonic: '',
    hasBackup: false,
    backupVerified: false,
  };
  return { meta: meta as never, sk: kp.sk };
}

/** A creation that wrote its secret and journal entry but never committed. */
async function createUncommitted(id: string) {
  const a = makeAccount(id);
  await AccountSecureStorage.storeAccountForCreation(
    a.meta,
    a.sk,
    AccountSecureStorage.getResetGeneration()
  );
  return a;
}

async function journalIds(): Promise<string[]> {
  return Object.keys(await AccountSecureStorage.readPendingCreatesStrict());
}

function blobHolds(ids: string[]) {
  mockBlobRead.mockResolvedValue({
    standardIds: ids,
    allIds: ids,
    standardAccounts: ids.map((id) => ({
      id,
      address: `address-${id}`,
      label: id,
    })),
  } as never);
}

function resetStores() {
  mockSecure.clear();
  mockKv.clear();
  (
    AccountSecureStorage as unknown as Record<string, unknown>
  ).unknownJournalDesired = undefined;
}

beforeEach(() => {
  resetStores();
  mockPrune.mockReset();
  mockBlobRead.mockReset();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockPrune.mockResolvedValue(true);
  (
    global as typeof globalThis & { __voiProcessSessionId?: string }
  ).__voiProcessSessionId = 'test-process-id';
});

it('drops the journal entry of a consistent id when asked', async () => {
  await createUncommitted('acctC');
  blobHolds(['acctC']);
  const secret = mockSecure.get(SECRET('acctC'));
  const result = await reconcileCrossStoreHalfState({
    dropCompletedCreates: true,
  });
  expect(result.ran).toBe(true);
  expect(await journalIds()).toEqual([]);
  expect(mockSecure.get(SECRET('acctC'))).toBe(secret);
  expect(result.orphanSecretsDeleted).toEqual([]);
  expect(result.orphanSecretsQuarantined).toEqual([]);
  expect(result.staleJournalDropped).toEqual([]);
  expect(mockPrune).not.toHaveBeenCalled();
});

it('keeps the entry without the option', async () => {
  await createUncommitted('acctC');
  blobHolds(['acctC']);
  await reconcileCrossStoreHalfState();
  expect(await journalIds()).toEqual(['acctC']);
});

it('keeps the entry on a report-only pass', async () => {
  await createUncommitted('acctC');
  blobHolds(['acctC']);
  mockKv.set(MARKER_KEY, '1');
  const result = await reconcileCrossStoreHalfState({
    dropCompletedCreates: true,
  });
  expect(result.reportOnly).toBe(true);
  expect(await journalIds()).toEqual(['acctC']);
});

it.each([
  ['a secret no blob account owns', 'orphan'],
  ['a blob account with no secret', 'phantom'],
] as const)(
  'handles %s the same with or without the option',
  async (_label, kind) => {
    const run = async (dropCompletedCreates: boolean) => {
      resetStores();
      mockPrune.mockClear();
      await createUncommitted('acctX');
      if (kind === 'phantom') mockSecure.delete(SECRET('acctX'));
      blobHolds(kind === 'phantom' ? ['acctX'] : []);
      const result = await reconcileCrossStoreHalfState({
        dropCompletedCreates,
      });
      return {
        result,
        secretPresent: mockSecure.has(SECRET('acctX')),
        journaled: await journalIds(),
        pruned: mockPrune.mock.calls.length,
      };
    };
    const without = await run(false);
    const withOption = await run(true);
    expect(withOption).toEqual(without);
    if (kind === 'orphan') {
      expect(without.result.orphanSecretsQuarantined).toEqual(['acctX']);
      expect(without.journaled).toEqual(['acctX']);
    } else {
      expect(without.result.phantomAccountsPruned).toEqual(['acctX']);
    }
  }
);

it('after the drop, a lost key can be put back by a restore repair', async () => {
  const a = await createUncommitted('acctC');
  blobHolds(['acctC']);
  const repair = () =>
    AccountSecureStorage.repairMissingKeyForRestore(
      a.meta,
      Uint8Array.from(a.sk),
      AccountSecureStorage.getResetGeneration(),
      async () => true
    );
  mockSecure.delete(SECRET('acctC'));
  await expect(repair()).resolves.toEqual({ kind: 'skipped' });

  mockSecure.clear();
  mockKv.clear();
  const b = await createUncommitted('acctC');
  await reconcileCrossStoreHalfState({ dropCompletedCreates: true });
  mockSecure.delete(SECRET('acctC'));
  await expect(
    AccountSecureStorage.repairMissingKeyForRestore(
      b.meta,
      Uint8Array.from(b.sk),
      AccountSecureStorage.getResetGeneration(),
      async () => true
    )
  ).resolves.toEqual({ kind: 'repaired' });
});
