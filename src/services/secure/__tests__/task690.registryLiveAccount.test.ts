// TASK-690: a quarantine-registry id that a wallet account now owns is
// released, at boot (an empty slot, or a key the vault can read) and after
// unlock (a key-matching slot on a PIN device), so the unlock sweep moves its
// key to the PIN envelope. Ids that may still be found keys stay. Real
// storage, wallet service, restore and reconcile; only the platform is in
// memory.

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
// The release waits for the shared Falcon self-test; each test decides when
// that wait ends (at once unless a test holds it).
let mockFalconReadiness: () => Promise<boolean> = async () => true;
jest.mock('@/services/secure/falcon/falconReady', () => ({
  ...jest.requireActual('@/services/secure/falcon/falconReady'),
  whenFalconReady: () => mockFalconReadiness(),
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { MultiAccountWalletService } from '@/services/wallet';
import { runPostUnlockSweep } from '@/services/wallet/postUnlockSweep';
import { restoreAccounts } from '@/services/backup/restorers';
import { wipeAllLocalData } from '@/services/wipe';
import { AccountType } from '@/types/wallet';
import { readFoundAccountsSummary } from '../foundAccounts';
import * as falconKeys from '../falcon/falconKeys';
import { runFalconSelfTest } from '../falcon/selfTest';
import {
  LEGACY,
  PIN,
  SECRET,
  SEEN_KEY,
  boot as bootOnly,
  addWatch,
  mockPlatform,
  newKey,
  pinDeviceWithTwoOrphans,
  readRegistry,
  readScanMap,
  resetAll,
  unlock,
  writeUnboundKey,
  type Orphan,
} from './fixtures/task478Helpers';

jest.setTimeout(60000);

const MISMATCH_LOG =
  '[quarantine] wallet id holds another key; kept quarantined:';

function backupRecord(o: Orphan) {
  return {
    id: o.id,
    address: o.address,
    publicKey: Buffer.from(algosdk.decodeAddress(o.address).publicKey).toString(
      'hex'
    ),
    type: AccountType.STANDARD,
    label: 'Restored',
    color: '#123456',
    isHidden: false,
    createdAt: new Date().toISOString(),
    mnemonic: algosdk.secretKeyToMnemonic(o.sk),
    hasBackup: true,
  } as never;
}

/** The slot's envelopes: Format A (device key) and the number of v2 blobs. */
function envelope(id: string): { formatA: boolean; v2: number } | 'absent' {
  const raw = mockPlatform.__secure.get(SECRET(id));
  if (!raw) return 'absent';
  const payload = JSON.parse(raw);
  return {
    formatA: !!payload.encryptedPrivateKey,
    v2: Array.isArray(payload.blobs) ? payload.blobs.length : 0,
  };
}

/** A wallet account under `id` with no slot write: wallet metadata only. */
async function addWalletAccount(
  id: string,
  address: string,
  type: AccountType
) {
  const now = new Date().toISOString();
  const wallet = MultiAccountWalletService as unknown as {
    addAccountToWallet: (meta: unknown, gen: number) => Promise<void>;
  };
  await wallet.addAccountToWallet(
    {
      id,
      address,
      publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
        'hex'
      ),
      type,
      label: 'Wallet',
      color: '#000000',
      isHidden: false,
      createdAt: now,
      importedAt: now,
      lastUsed: now,
      mnemonic: '',
      hasBackup: false,
      backupVerified: false,
    },
    AccountSecureStorage.getResetGeneration()
  );
}

function listed(): string[] {
  return JSON.parse(mockPlatform.__kv.get('voi_account_list') ?? '[]');
}

function unlistOnly(id: string) {
  mockPlatform.__kv.set(
    'voi_account_list',
    JSON.stringify(listed().filter((entry) => entry !== id))
  );
}

function seenList(): string[] {
  const raw = mockPlatform.__kv.get(SEEN_KEY);
  return raw === undefined ? [] : JSON.parse(raw);
}

function mismatchWarns(warn: jest.SpyInstance) {
  return warn.mock.calls.filter((call) => call[0] === MISMATCH_LOG);
}

/**
 * The PIN device with two found keys, then a restore in place over the
 * Format-A one (`orphan-a`): the wallet owns it, its slot still holds the
 * device-key envelope, and the registry still names it. The found-accounts
 * scan map and notice record both name it too. The vault is left unlocked.
 */
async function restoredInPlaceOverFoundKey() {
  const { v2, formatA } = await pinDeviceWithTwoOrphans();
  await AccountSecureStorage.scanQuarantinedAddresses([formatA.id], []);
  await AccountSecureStorage.markFoundNoticeSeen([formatA.id]);
  expect(readScanMap()).toHaveProperty(formatA.id);
  expect(seenList()).toContain(formatA.id);

  const result = await restoreAccounts([backupRecord(formatA)]);
  expect(result.records.map((r) => r.outcome)).toEqual(['added-in-place']);
  expect(envelope(formatA.id)).toEqual({ formatA: true, v2: 0 });
  expect(readRegistry()).toContain(formatA.id);
  return { v2, formatA };
}

let warn: jest.SpyInstance;
let release: jest.SpyInstance;
beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  mockFalconReadiness = async () => true;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  release = jest.spyOn(
    AccountSecureStorage,
    'releaseWalletOwnedQuarantinedIds'
  );
});

/**
 * One boot, then a wait for the quarantine release the reconcile started
 * (it does not await it), so the registry reads its outcome.
 */
async function boot() {
  const before = release.mock.results.length;
  const result = await bootOnly();
  await Promise.allSettled(
    release.mock.results.slice(before).map((r) => r.value)
  );
  return result;
}

describe('a wallet-owned registry id is released', () => {
  it('T1: PIN set, restored in place over a Format-A found key: kept at a locked boot, released after unlock, then swept to the PIN envelope', async () => {
    const { v2, formatA } = await restoredInPlaceOverFoundKey();

    await boot();
    // Locked: the slot reads unreadable, so the boot keeps the id.
    expect(readRegistry()).toContain(formatA.id);

    unlock();
    await runPostUnlockSweep();

    expect(envelope(formatA.id)).toEqual({ formatA: false, v2: 1 });
    expect(readRegistry()).toEqual([v2.id]);
    expect(readScanMap() ?? {}).not.toHaveProperty(formatA.id);
    expect(seenList()).not.toContain(formatA.id);
    const key = await AccountSecureStorage.getPrivateKey(formatA.id);
    expect(key?.length).toBe(64);
    expect(Buffer.from(key!).equals(Buffer.from(formatA.sk))).toBe(true);
    expect(mismatchWarns(warn)).toEqual([]);
  });

  it('T13: with no Falcon account owning a registry id, the release never waits for the Falcon self-test', async () => {
    const { v2, formatA } = await restoredInPlaceOverFoundKey();
    const readiness = jest.fn(async () => true);
    mockFalconReadiness = readiness;

    await boot();
    unlock();
    await runPostUnlockSweep();

    expect(readRegistry()).toEqual([v2.id]);
    expect(envelope(formatA.id)).toEqual({ formatA: false, v2: 1 });
    expect(readiness).not.toHaveBeenCalled();
  });

  it('T2: a wallet-owned registry id whose slot is empty is released at a locked boot', async () => {
    const { v2, formatA } = await pinDeviceWithTwoOrphans();
    mockPlatform.__secure.delete(SECRET(formatA.id));
    mockPlatform.__secure.delete(LEGACY(formatA.id));
    const journal = JSON.parse(
      mockPlatform.__kv.get('voi_pending_account_creates') ?? '{}'
    );
    delete journal[formatA.id];
    mockPlatform.__kv.set(
      'voi_pending_account_creates',
      JSON.stringify(journal)
    );
    await addWalletAccount(formatA.id, formatA.address, AccountType.LEDGER);
    expect(readRegistry()).toContain(formatA.id);

    await boot();

    expect(readRegistry()).toEqual([v2.id]);
    expect(envelope(formatA.id)).toBe('absent');
  });

  it('T10: no PIN, quarantined, restored in place, then a PIN: released after unlock and no PIN-wrapped found key is left', async () => {
    const k = await writeUnboundKey('k1');
    await boot();
    expect(readRegistry()).toEqual(['k1']);
    const result = await restoreAccounts([backupRecord(k)]);
    expect(result.records.map((r) => r.outcome)).toEqual(['added-in-place']);
    await AccountSecureStorage.setupPin(PIN, 'pin');
    expect(envelope('k1')).toMatchObject({ v2: 1 });

    await boot();
    expect(readRegistry()).toEqual(['k1']);
    unlock();
    await runPostUnlockSweep();

    expect(readRegistry()).toEqual([]);
    expect(mockPlatform.__kv.has('voi_reconcile_quarantined_ids')).toBe(false);
    expect(await AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()).toBe(
      false
    );
    const key = await AccountSecureStorage.getPrivateKey('k1');
    expect(key?.length).toBe(64);
  });

  it('T5: after the release, Delete Everything still erases the account’s key', async () => {
    const { formatA } = await restoredInPlaceOverFoundKey();
    await boot();
    unlock();
    await runPostUnlockSweep();
    expect(readRegistry()).not.toContain(formatA.id);
    expect(envelope(formatA.id)).not.toBe('absent');

    await wipeAllLocalData().catch(() => undefined);

    expect(envelope(formatA.id)).toBe('absent');
    expect(mockPlatform.__secure.has(LEGACY(formatA.id))).toBe(false);
  });
});

describe('ids that may still be found keys stay in the registry', () => {
  it('T3: a wallet-owned, listed, key-bearing id whose slot holds another address’s key stays, and the warn names only the id', async () => {
    const k = await writeUnboundKey('k1');
    await boot();
    expect(readRegistry()).toEqual(['k1']);
    const other = newKey();
    await addWalletAccount('k1', other.address, AccountType.STANDARD);
    expect(listed()).toContain('k1');
    const slotBefore = mockPlatform.__secure.get(SECRET('k1'));

    await boot();

    expect(readRegistry()).toEqual(['k1']);
    expect(mockPlatform.__secure.get(SECRET('k1'))).toBe(slotBefore);
    expect(mismatchWarns(warn)).toEqual([[MISMATCH_LOG, 'k1']]);
    const logged = JSON.stringify(warn.mock.calls);
    const skHex = Buffer.from(k.sk).toString('hex');
    const skB64 = Buffer.from(k.sk).toString('base64');
    for (const secretish of [k.address, other.address, skHex, skB64])
      expect(logged).not.toContain(secretish);
  });

  it('T4: a registry id no wallet account owns stays and is still a found account', async () => {
    const { v2, formatA } = await pinDeviceWithTwoOrphans();

    await boot();
    unlock();
    await runPostUnlockSweep();

    expect([...readRegistry()].sort()).toEqual([formatA.id, v2.id].sort());
    const summary = await readFoundAccountsSummary();
    expect(summary.presentCount).toBe(2);
    expect([...summary.unscannedIds].sort()).toEqual(
      [formatA.id, v2.id].sort()
    );
    expect(envelope(formatA.id)).toEqual({ formatA: true, v2: 0 });
  });

  it('T6: a wallet-owned watch account whose slot holds a secret stays', async () => {
    const k = await writeUnboundKey('k1');
    await boot();
    await addWalletAccount('k1', k.address, AccountType.WATCH);
    expect(listed()).toContain('k1');

    await boot();

    expect(readRegistry()).toEqual(['k1']);
    expect(mismatchWarns(warn)).toEqual([]);
  });

  it('T6b: a wallet-owned Ledger account whose slot holds a secret stays', async () => {
    const k = await writeUnboundKey('k1');
    await boot();
    await addWalletAccount('k1', k.address, AccountType.LEDGER);

    await boot();

    expect(readRegistry()).toEqual(['k1']);
  });

  it('T7: a wallet-owned key-bearing id that is not on the account list stays', async () => {
    const k = await writeUnboundKey('k1');
    await boot();
    unlistOnly('k1');
    await addWalletAccount('k1', k.address, AccountType.STANDARD);
    expect(listed()).not.toContain('k1');

    await boot();

    expect(readRegistry()).toEqual(['k1']);
    expect(envelope('k1')).toEqual({ formatA: true, v2: 0 });
  });

  it('T8: the release re-reads the wallet: an id the wallet stopped owning after the reconcile read it stays', async () => {
    const k = await writeUnboundKey('k1');
    await boot();
    await addWalletAccount('k1', k.address, AccountType.STANDARD);
    const real = await MultiAccountWalletService.readWalletStrict();
    const withoutK1 = {
      ...real!,
      accounts: real!.accounts.filter((account) => account.id !== 'k1'),
    };
    const walletRead = jest
      .spyOn(MultiAccountWalletService, 'readWalletStrict')
      .mockResolvedValue(withoutK1);

    const result = await boot();

    // The reconcile's own read still saw k1 owned (not quarantined again)...
    expect(result.ran).toBe(true);
    expect(result.orphanSecretsQuarantined).toEqual([]);
    // ...and the release decided from its own read, which no longer owns it.
    expect(walletRead).toHaveBeenCalled();
    expect(readRegistry()).toEqual(['k1']);
  });

  it('T9: a locked PIN boot keeps owned key-bearing ids whose keys are Format A or v2-only; the unlock releases them', async () => {
    const { v2, formatA } = await pinDeviceWithTwoOrphans();
    expect(envelope(v2.id)).toEqual({ formatA: false, v2: 1 });
    const restored = await restoreAccounts([backupRecord(formatA)]);
    expect(restored.records.map((r) => r.outcome)).toEqual(['added-in-place']);
    // The v2-only slot: the wallet takes the id without a slot write.
    await addWalletAccount(v2.id, v2.address, AccountType.STANDARD);
    expect(listed()).toEqual(expect.arrayContaining([formatA.id, v2.id]));
    expect(envelope(formatA.id)).toEqual({ formatA: true, v2: 0 });
    expect(envelope(v2.id)).toEqual({ formatA: false, v2: 1 });

    await boot();

    expect([...readRegistry()].sort()).toEqual([formatA.id, v2.id].sort());
    expect(mismatchWarns(warn)).toEqual([]);

    unlock();
    await runPostUnlockSweep();
    expect(readRegistry()).toEqual([]);
    expect(mismatchWarns(warn)).toEqual([]);
  });
});

describe('the post-unlock step', () => {
  it('T11: a release that rejects never rejects the step, and the sweep still runs', async () => {
    jest
      .spyOn(AccountSecureStorage, 'releaseWalletOwnedQuarantinedIds')
      .mockRejectedValue(new Error('release failed'));
    const sweep = jest
      .spyOn(AccountSecureStorage, 'migrateAllAccountsToV2')
      .mockResolvedValue(undefined);

    await expect(runPostUnlockSweep()).resolves.toBeUndefined();

    expect(sweep).toHaveBeenCalledTimes(1);
  });
});

describe('a Falcon account restored over its found key', () => {
  beforeAll(async () => {
    expect((await runFalconSelfTest()).ok).toBe(true);
  });

  /** A Falcon key written by an interrupted create (no wallet account). */
  async function writeUnboundFalconKey(id: string) {
    const entropy = algosdk.generateAccount().sk.slice(0, 32);
    const derived = falconKeys.deriveFalcon(entropy);
    const now = new Date().toISOString();
    const publicKey = Buffer.from(
      algosdk.decodeAddress(derived.address).publicKey
    ).toString('hex');
    await AccountSecureStorage.storeAccountForCreation(
      {
        id,
        address: derived.address,
        publicKey,
        type: AccountType.FALCON,
        scheme: 'f1',
        salt: derived.salt,
        falconPublicKey: falconKeys.falconPublicKeyHex(derived.publicKey),
        label: `Lost ${id}`,
        color: '#000000',
        isHidden: false,
        createdAt: now,
        importedAt: now,
        lastUsed: now,
        hasBackup: false,
        backupVerified: false,
      } as never,
      entropy.slice(),
      AccountSecureStorage.getResetGeneration()
    );
    const record = {
      id,
      address: derived.address,
      publicKey,
      type: AccountType.FALCON,
      scheme: 'f1',
      salt: derived.salt,
      label: 'Restored',
      color: '#123456',
      isHidden: false,
      createdAt: now,
      mnemonic: algosdk.mnemonicFromSeed(entropy),
      hasBackup: true,
    } as never;
    return { id, record };
  }

  it('T12: PIN set, restored in place: with Falcon readiness pending at unlock nothing is inspected; once it settles the id is released and swept to the PIN envelope', async () => {
    await addWatch();
    await AccountSecureStorage.setupPin(PIN, 'pin');
    unlock();
    const f = await writeUnboundFalconKey('orphan-falcon');
    await boot();
    expect(readRegistry()).toEqual([f.id]);
    unlock();
    const restored = await restoreAccounts([f.record]);
    expect(restored.records.map((r) => r.outcome)).toEqual(['added-in-place']);
    expect(envelope(f.id)).toEqual({ formatA: true, v2: 0 });

    await boot();
    expect(readRegistry()).toEqual([f.id]);

    // A cold start: the Falcon self-test has not settled, so a Falcon key
    // reads unreadable until it does.
    let available = false;
    jest
      .spyOn(falconKeys, 'isFalconAvailable')
      .mockImplementation(() => available);
    let settle!: () => void;
    mockFalconReadiness = () =>
      new Promise<boolean>((resolve) => {
        settle = () => {
          available = true;
          resolve(true);
        };
      });
    const inspect = jest.spyOn(
      AccountSecureStorage as unknown as {
        inspectSlotUnderOneVaultState: (...args: unknown[]) => unknown;
      },
      'inspectSlotUnderOneVaultState'
    );

    unlock();
    const sweep = runPostUnlockSweep();
    for (let i = 0; i < 5; i++)
      await new Promise((resolve) => setImmediate(resolve));

    expect(inspect).not.toHaveBeenCalled();
    expect(readRegistry()).toEqual([f.id]);
    expect(envelope(f.id)).toEqual({ formatA: true, v2: 0 });

    settle();
    await sweep;

    expect(inspect).toHaveBeenCalledWith(f.id, expect.any(String), 'falcon');
    expect(readRegistry()).toEqual([]);
    expect(envelope(f.id)).toEqual({ formatA: false, v2: 1 });
    expect(mismatchWarns(warn)).toEqual([]);
  });
});
