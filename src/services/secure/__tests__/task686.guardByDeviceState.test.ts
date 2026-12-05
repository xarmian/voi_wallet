// Every restore on a device with no PIN protects found ids, without an option.
// SECURITY NOTE: throwaway keys only; nothing is logged.

jest.mock('@/platform', () =>
  require('./fixtures/task478Platform').createTask478Platform()
);
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiRemove: jest.fn(async () => {}),
    multiSet: jest.fn(async () => {}),
    getAllKeys: jest.fn(async () => []),
  },
}));
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));

import algosdk from 'algosdk';
import * as platform from '@/platform';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';
import {
  LEGACY,
  PIN,
  REGISTRY_KEY,
  SECRET,
  boot,
  mockPlatform,
  readRegistry,
  resetAll,
  slotState,
  unlock,
  writeUnboundKey,
  type Orphan,
} from './fixtures/task478Helpers';

jest.setTimeout(15000);

const READ_TIMEOUT_MS = 5000;
const METADATA = (id: string) => `voi_account_metadata_${id}`;

function standardMeta(id: string, address: string): AccountMetadata {
  return {
    id,
    address,
    publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
      'hex'
    ),
    type: AccountType.STANDARD,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
    importedAt: new Date().toISOString(),
    lastUsed: new Date().toISOString(),
    mnemonic: '',
    hasBackup: true,
    backupVerified: false,
  } as AccountMetadata;
}

function watchMeta(id: string): AccountMetadata {
  const address = algosdk.generateAccount().addr.toString();
  return {
    id,
    address,
    publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
      'hex'
    ),
    type: AccountType.WATCH,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
    lastUsed: new Date().toISOString(),
  } as AccountMetadata;
}

/**
 * The state a forgotten-PIN restore writes into: a boot quarantined
 * `orphan-a`, a device-key envelope that reads without the PIN, then the
 * flagged removal unlisted it and removed the PIN. The vault is empty.
 */
async function forgottenPinDevice(): Promise<Orphan> {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  const orphan = await writeUnboundKey('orphan-a');
  await boot();
  expect(readRegistry()).toEqual(['orphan-a']);
  await AccountSecureStorage.removeCredentialForForgottenPin({
    allowQuarantinedListed: true,
    readWalletAccounts: async () => [],
  });
  expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
  expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  expect(await slotState('orphan-a', orphan.address)).toBe('key-matches');
  return orphan;
}

/** A key outside the registry whose slot reads key-matches, written with no PIN. */
async function ownKey(id = 'acct-1'): Promise<Orphan> {
  const key = await writeUnboundKey(id);
  expect(readRegistry()).not.toContain(id);
  expect(await slotState(id, key.address)).toBe('key-matches');
  return key;
}

/** An id's slot, its metadata and the registry, byte for byte. */
const recordsOf = (id: string) => ({
  slot: mockPlatform.__secure.get(SECRET(id)),
  legacySlot: mockPlatform.__secure.get(LEGACY(id)),
  metadataKv: mockPlatform.__kv.get(METADATA(id)),
  metadataSecure: mockPlatform.__secure.get(METADATA(id)),
  registry: mockPlatform.__kv.get(REGISTRY_KEY),
});

const snapshot = () => ({
  secure: new Map(mockPlatform.__secure),
  kv: new Map(mockPlatform.__kv),
});

const spyRegistryRead = () =>
  jest.spyOn(AccountSecureStorage, 'readQuarantinedIdsStrict');

/** Make the registry read reject, or never settle. */
function breakRegistryRead(how: 'reject' | 'hang') {
  const read = platform.storage.getItem.bind(platform.storage);
  jest
    .spyOn(platform.storage, 'getItem')
    .mockImplementation((k: string) =>
      k === REGISTRY_KEY
        ? how === 'reject'
          ? Promise.reject(new Error('storage unavailable'))
          : new Promise<string | null>(() => {})
        : read(k)
    );
}

type Fault = 'corrupt' | 'reject' | 'hang';

/** Make the registry corrupt, or its read reject or never settle. */
function applyFault(fault: Fault) {
  if (fault === 'corrupt') mockPlatform.__kv.set(REGISTRY_KEY, 'not json');
  else breakRegistryRead(fault);
}

/** Settle `call`; under a hang, run past the read bound. */
async function settle(
  fault: Fault,
  call: () => Promise<unknown>
): Promise<unknown> {
  if (fault !== 'hang') {
    return call().then(
      () => 'resolved',
      (e: unknown) => e
    );
  }
  jest.useFakeTimers();
  const settled = call().then(
    () => 'resolved',
    (e: unknown) => e
  );
  await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
  jest.useRealTimers();
  return settled;
}

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
});

describe('restore guard on a device with no PIN and no option', () => {
  it.each(['key-matches', 'empty'] as const)(
    'U1/U2: a registry id whose slot is %s gets a fresh id',
    async (state) => {
      const orphan = await forgottenPinDevice();
      if (state === 'empty') {
        mockPlatform.__secure.delete(SECRET('orphan-a'));
        // The helper leaves a journal entry that an earlier install would lose.
        mockPlatform.__kv.delete('voi_pending_account_creates');
      }
      const records = recordsOf('orphan-a');
      const registryRead = spyRegistryRead();
      const result = await AccountSecureStorage.storeAccountForRestore(
        standardMeta('orphan-a', orphan.address),
        orphan.sk.slice(),
        AccountSecureStorage.getResetGeneration()
      );

      expect(result.kind).toBe('written');
      const written = result as Extract<typeof result, { kind: 'written' }>;
      expect({ id: written.id, reassigned: written.reassigned }).toEqual({
        id: expect.not.stringMatching(/^orphan-a$/),
        reassigned: true,
      });
      expect(recordsOf('orphan-a')).toEqual(records);
      expect(registryRead).toHaveBeenCalledTimes(1);
      expect(await AccountSecureStorage.readAccountListStrict()).toEqual([
        written.id,
      ]);
    }
  );

  it('U3: a key-less watch record on an empty registry slot gets a fresh id', async () => {
    await forgottenPinDevice();
    mockPlatform.__secure.delete(SECRET('orphan-a'));
    const records = recordsOf('orphan-a');
    const result = await AccountSecureStorage.storeKeylessAccountForRestore(
      watchMeta('orphan-a'),
      AccountSecureStorage.getResetGeneration()
    );

    expect(result.reassigned).toBe(true);
    expect(result.id).not.toBe('orphan-a');
    expect(recordsOf('orphan-a')).toEqual(records);
  });

  it('U4: a matching key outside the registry stays in place after one registry read', async () => {
    await forgottenPinDevice();
    const key = await ownKey();
    const registryRead = spyRegistryRead();
    const result = await AccountSecureStorage.storeAccountForRestore(
      standardMeta('acct-1', key.address),
      key.sk.slice(),
      AccountSecureStorage.getResetGeneration()
    );

    expect(result).toMatchObject({ kind: 'in-place', id: 'acct-1' });
    expect(registryRead).toHaveBeenCalledTimes(1);
  });

  it.each(['reject', 'hang'] as const)(
    'U5: a PIN presence read that will %s throws without writing',
    async (fault) => {
      await forgottenPinDevice();
      const pinRead = jest.spyOn(AccountSecureStorage, 'hasPinStrict');
      if (fault === 'reject')
        pinRead.mockRejectedValueOnce(new Error('PIN presence unavailable'));
      else pinRead.mockImplementationOnce(() => new Promise<boolean>(() => {}));
      const before = snapshot();
      const writes = mockPlatform.__state.writes.length;
      const outcome = await settle(fault, () =>
        AccountSecureStorage.storeKeylessAccountForRestore(
          watchMeta('watch-1'),
          AccountSecureStorage.getResetGeneration()
        )
      );

      expect(outcome).toBeInstanceOf(Error);
      if (fault === 'hang')
        expect((outcome as Error).message).toMatch(/timed out/);
      expect(mockPlatform.__state.writes.length).toBe(writes);
      expect(snapshot()).toEqual(before);
    }
  );

  it.each(['corrupt', 'reject', 'hang'] as const)(
    'U6: a registry read that is %s throws without writing',
    async (fault) => {
      await forgottenPinDevice();
      applyFault(fault);
      const before = snapshot();
      const writes = mockPlatform.__state.writes.length;
      const outcome = await settle(fault, () =>
        AccountSecureStorage.storeKeylessAccountForRestore(
          watchMeta('watch-1'),
          AccountSecureStorage.getResetGeneration()
        )
      );

      expect(outcome).toBeInstanceOf(Error);
      if (fault === 'hang')
        expect((outcome as Error).message).toMatch(/timed out/);
      expect(mockPlatform.__state.writes.length).toBe(writes);
      expect(snapshot()).toEqual(before);
    }
  );
});
