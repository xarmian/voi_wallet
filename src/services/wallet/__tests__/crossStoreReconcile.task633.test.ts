// TASK-633: ids salvaged from a corrupt pending-create journal, once a create
// rewrites the journal, go through the boot reconcile's existing rules. A listed,
// blob-owned account is untouched, and an interrupted unlisted creation is
// handled exactly as it would be had the journal never been torn. Real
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
    deviceId: { getDeviceId: async () => 'task633-device' },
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
import { DuplicatePendingCreateError } from '@/types/wallet';

const JOURNAL_KEY = 'voi_pending_account_creates';
const QUARANTINE_KEY = 'voi_reconcile_quarantined_ids';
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

/** Create and commit an account the way the create flow does. */
async function createAndCommit(id: string): Promise<void> {
  const a = makeAccount(id);
  const token = await AccountSecureStorage.storeAccountForCreation(
    a.meta,
    a.sk,
    AccountSecureStorage.getResetGeneration()
  );
  await expect(
    AccountSecureStorage.commitPendingCreate(id, token, { upgrade: false })
  ).resolves.toBe(true);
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

it('keeps a listed, blob-owned account whose id was salvaged from a torn journal', async () => {
  await createAndCommit('acctL');
  const secretL = mockSecure.get(SECRET('acctL'));
  expect(secretL).toBeTruthy();
  mockKv.set(JOURNAL_KEY, '{"acctL":"t9","acctX":"t');
  blobHolds(['acctL', 'acctB']);
  await createAndCommit('acctB');
  const result = await reconcileCrossStoreHalfState();
  expect(result.ran).toBe(true);
  expect(result.orphanSecretsDeleted).toEqual([]);
  expect(result.orphanSecretsQuarantined).toEqual([]);
  expect(result.phantomAccountsPruned).toEqual([]);
  expect(mockPrune).not.toHaveBeenCalled();
  expect(mockSecure.get(SECRET('acctL'))).toBe(secretL);
  await expect(AccountSecureStorage.readAccountListStrict()).resolves.toEqual(
    expect.arrayContaining(['acctL', 'acctB'])
  );
});

it('handles an interrupted unlisted creation the same whether or not the journal was torn', async () => {
  const run = async (journalText: string) => {
    resetStores();
    // Account A: secret written and journaled, never listed, not in the blob.
    mockSecure.set(SECRET('acctA'), 'interrupted-secret-a');
    mockKv.set(JOURNAL_KEY, journalText);
    blobHolds(['acctB']);
    await createAndCommit('acctB');
    const result = await reconcileCrossStoreHalfState();
    const journal = await AccountSecureStorage.readPendingCreatesStrict();
    return {
      result,
      secretA: mockSecure.get(SECRET('acctA')) ?? null,
      quarantine: mockKv.get(QUARANTINE_KEY) ?? null,
      journaled: Object.keys(journal).sort(),
      listed: (await AccountSecureStorage.readAccountListStrict()).sort(),
    };
  };
  const untorn = await run(JSON.stringify({ acctA: 't7' }));
  const torn = await run('{"acctA":"t7","ac');
  expect(untorn.result.orphanSecretsQuarantined).toEqual(['acctA']);
  expect(untorn.secretA).toBe('interrupted-secret-a');
  expect(torn).toEqual(untorn);
});

it('a restore refused on a salvaged id with an empty slot succeeds after the next reconcile drops it', async () => {
  // A restore interrupted while journaling R, before R's secret was written,
  // then the journal tore: R is salvaged, and its slot is empty.
  mockKv.set(JOURNAL_KEY, '{"acctR":"t3","ac');
  blobHolds([]);
  const record = makeAccount('acctR');
  const restore = () =>
    AccountSecureStorage.storeAccountForRestore(
      record.meta,
      record.sk,
      AccountSecureStorage.getResetGeneration()
    );
  await expect(restore()).rejects.toBeInstanceOf(DuplicatePendingCreateError);
  expect(mockSecure.has(SECRET('acctR'))).toBe(false);
  const result = await reconcileCrossStoreHalfState();
  expect(result.ran).toBe(true);
  expect(result.staleJournalDropped).toEqual(['acctR']);
  const retried = await restore();
  expect(retried.kind).toBe('written');
  if (retried.kind !== 'written') return;
  await expect(
    AccountSecureStorage.commitPendingCreate('acctR', retried.token, {
      upgrade: false,
    })
  ).resolves.toBe(true);
  expect(mockSecure.has(SECRET('acctR'))).toBe(true);
  await expect(
    AccountSecureStorage.readPendingCreatesStrict()
  ).resolves.toEqual({});
});
