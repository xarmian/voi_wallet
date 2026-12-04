// The undo of a metadata-only restore write puts back what the id had before
// the attempt. An id that was already in the account list (a quarantined key
// whose wallet record was lost keeps its list entry) keeps that entry and its
// prior metadata byte for byte; only an id this attempt added is removed. The
// undo never touches a key slot.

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
jest.mock('react-native-quick-crypto', () => {
  const nodeCrypto = require('crypto');
  return { pbkdf2: nodeCrypto.pbkdf2, scrypt: nodeCrypto.scrypt };
});

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';
import { restoreAccounts } from '@/services/backup/restorers';
import type { BackupAccountData } from '@/services/backup/types';
import { AccountType } from '@/types/wallet';
import { closeWipeWindow, openWipeWindow } from '@/services/wipe/gate';
import {
  PIN,
  SECRET,
  mockPlatform,
  pinDeviceWithTwoOrphans,
  resetAll,
  slotState,
  type Orphan,
} from './fixtures/task478Helpers';

const LIST_KEY = 'voi_account_list';
const META = (id: string) => `voi_account_metadata_${id}`;

function listed(): string[] {
  const raw = mockPlatform.__kv.get(LIST_KEY);
  return raw === undefined ? [] : JSON.parse(raw);
}

/** The file's record for an orphan: its own id, address and phrase. */
function standardRecord(o: Orphan): BackupAccountData {
  return {
    id: o.id,
    address: o.address,
    publicKey: Buffer.from(algosdk.decodeAddress(o.address).publicKey).toString(
      'hex'
    ),
    type: AccountType.STANDARD,
    label: 'From the file',
    color: '#123456',
    isHidden: false,
    createdAt: new Date().toISOString(),
    mnemonic: algosdk.secretKeyToMnemonic(o.sk),
    hasBackup: true,
  } as BackupAccountData;
}

/** A key-less rekeyed record for the orphan's id and address. */
function keylessRekeyed(o: Orphan): BackupAccountData {
  return {
    id: o.id,
    address: o.address,
    publicKey: Buffer.from(algosdk.decodeAddress(o.address).publicKey).toString(
      'hex'
    ),
    type: AccountType.REKEYED,
    label: 'Rekeyed from the file',
    color: '#123456',
    isHidden: false,
    createdAt: new Date().toISOString(),
    authAddress: algosdk.generateAccount().addr.toString(),
    originalOwner: true,
    canSign: false,
  } as unknown as BackupAccountData;
}

function laterRecord(): BackupAccountData {
  const kp = algosdk.generateAccount();
  return standardRecord({
    id: 'later',
    address: kp.addr.toString(),
    sk: kp.sk,
  });
}

/** Makes the record with id `later` fail, so the attempt rolls back before
 *  the persist. `onLater` runs first (to arm a fault, for example). */
function failLaterRecord(onLater?: () => void) {
  const real =
    AccountSecureStorage.storeAccountForRestore.bind(AccountSecureStorage);
  jest
    .spyOn(AccountSecureStorage, 'storeAccountForRestore')
    .mockImplementation(async (account, key, gen, ctx) => {
      if (account.id === 'later') {
        onLater?.();
        throw new Error('later record failed');
      }
      return real(account, key, gen, ctx);
    });
}

/** What the attempt must leave as it found it. */
function stateOf(o: Orphan) {
  return {
    listed: listed().includes(o.id),
    metadata: mockPlatform.__kv.get(META(o.id)),
    slot: mockPlatform.__secure.get(SECRET(o.id)),
  };
}

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
});

describe('restore undo keeps an id that was listed before the attempt', () => {
  it('(a) an in-place add over a listed orphan, rolled back before the persist: list entry, metadata and slot unchanged', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    const before = stateOf(v2);
    expect(before.listed).toBe(true);
    expect(typeof before.metadata).toBe('string');
    expect(typeof before.slot).toBe('string');
    failLaterRecord();
    const undo = jest.spyOn(AccountSecureStorage, 'removeAccountMetadataOnly');

    await expect(
      restoreAccounts([standardRecord(v2), laterRecord()])
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });

    expect(undo).toHaveBeenCalledTimes(1);
    expect(stateOf(v2)).toEqual(before);
    expect(await slotState(v2.id, v2.address)).toBe('key-matches');
  });

  it('(b) the merge skipped the in-place record: list entry and metadata unchanged', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    const before = stateOf(v2);
    jest
      .spyOn(MultiAccountWalletService, 'mergeRestoredAccounts')
      .mockResolvedValue({
        added: [],
        skipped: [{ id: v2.id, reason: 'address' }],
        hadAccounts: true,
      });
    const undo = jest.spyOn(AccountSecureStorage, 'removeAccountMetadataOnly');

    const result = await restoreAccounts([standardRecord(v2)]);

    expect(result.records.map((r) => r.outcome)).toEqual([
      'kept-device-record',
    ]);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(stateOf(v2)).toEqual(before);
  });

  it('(c) a bound key-less record over a listed orphan, rolled back: list entry, metadata and slot unchanged', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    const before = stateOf(v2);
    const keyless = jest.spyOn(
      AccountSecureStorage,
      'storeKeylessAccountForRestore'
    );
    failLaterRecord();

    await expect(
      restoreAccounts([keylessRekeyed(v2), laterRecord()], {
        oldPinSession: { epoch: SessionKeyVault.currentEpoch() },
      })
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });

    // The record took the bound path: its own id, over the key on the device.
    expect(keyless).toHaveBeenCalledTimes(1);
    expect(await keyless.mock.results[0].value).toMatchObject({
      id: v2.id,
      bound: true,
    });
    expect(stateOf(v2)).toEqual(before);
    expect(await slotState(v2.id, v2.address)).toBe('key-matches');
  });

  it('(d) an id that was not listed before: the undo removes its metadata and its list entry', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    mockPlatform.__kv.set(
      LIST_KEY,
      JSON.stringify(listed().filter((id) => id !== v2.id))
    );
    mockPlatform.__kv.delete(META(v2.id));
    const slotBefore = mockPlatform.__secure.get(SECRET(v2.id));
    failLaterRecord();

    await expect(
      restoreAccounts([standardRecord(v2), laterRecord()])
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });

    expect(listed()).not.toContain(v2.id);
    expect(mockPlatform.__kv.has(META(v2.id))).toBe(false);
    expect(mockPlatform.__secure.get(SECRET(v2.id))).toBe(slotBefore);
  });

  it('(e) the prior metadata cannot be written back: the list entry stays, the failure is logged, the restore fails as before', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    const before = stateOf(v2);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    failLaterRecord(() => {
      mockPlatform.__state.fault = (op, key) =>
        op === 'kv.set' && key === META(v2.id) ? 'reject' : undefined;
    });

    await expect(
      restoreAccounts([standardRecord(v2), laterRecord()])
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
    mockPlatform.__state.fault = undefined;

    expect(listed()).toContain(v2.id);
    expect(mockPlatform.__secure.get(SECRET(v2.id))).toBe(before.slot);
    const messages = warn.mock.calls.map(([message]) => String(message));
    // The undo logs the failed write-back, and the call site logs the rollback
    // failure as it always has.
    expect(
      messages.some((m) => m.includes('prior account metadata not written'))
    ).toBe(true);
    expect(messages.some((m) => m.includes('Restore rollback failed'))).toBe(
      true
    );
    // Nothing logged names the key material.
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(before.slot!);
  });

  it('(f) after the rolled-back restore of (a), a PIN change rewraps the orphan: its key reads under the new PIN', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    failLaterRecord();
    await expect(
      restoreAccounts([standardRecord(v2), laterRecord()])
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
    jest.restoreAllMocks();

    await AccountSecureStorage.changePin(PIN, '654321', 'pin');
    SessionKeyVault.clear();
    AccountSecureStorage.clearPrivateKeyCache();
    SessionKeyVault.set('654321', 'pin');

    expect(await slotState(v2.id, v2.address)).toBe('key-matches');
  });

  it('(g) a reset runs before the rollback: nothing is written back, so the wipe wins', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    expect(listed()).toContain(v2.id);
    const real =
      AccountSecureStorage.storeAccountForRestore.bind(AccountSecureStorage);
    jest
      .spyOn(AccountSecureStorage, 'storeAccountForRestore')
      .mockImplementation(async (account, key, gen, ctx) => {
        if (account.id === 'later') {
          // A full reset lands between the in-place write and the rollback.
          await AccountSecureStorage.clearAll();
          throw new Error('later record failed');
        }
        return real(account, key, gen, ctx);
      });
    const undo = jest.spyOn(AccountSecureStorage, 'removeAccountMetadataOnly');

    await expect(
      restoreAccounts([standardRecord(v2), laterRecord()])
    ).rejects.toBeDefined();

    expect(undo).toHaveBeenCalledTimes(1);
    expect(mockPlatform.__kv.has(META(v2.id))).toBe(false);
    expect(listed()).not.toContain(v2.id);
  });

  it('(h) a reset requested inside the in-place write, before its snapshot: the undo still sees it and writes nothing back', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    expect(listed()).toContain(v2.id);
    // The reset is requested while the writer holds the key mutex, after its
    // entry check and before its snapshot reads: clearAll moves the
    // generation at once and queues its wipe behind the writer.
    const storage = AccountSecureStorage as unknown as {
      inspectSlotUnderOneVaultState: (...args: unknown[]) => Promise<unknown>;
    };
    const realInspect =
      storage.inspectSlotUnderOneVaultState.bind(AccountSecureStorage);
    let resetRequested: Promise<void> | undefined;
    jest
      .spyOn(storage, 'inspectSlotUnderOneVaultState')
      .mockImplementation(async (...args: unknown[]) => {
        const result = await realInspect(...args);
        if (args[0] === v2.id && resetRequested === undefined) {
          resetRequested = AccountSecureStorage.clearAll();
        }
        return result;
      });
    failLaterRecord();

    await expect(
      restoreAccounts([standardRecord(v2), laterRecord()])
    ).rejects.toBeDefined();
    await resetRequested;

    expect(resetRequested).toBeDefined();
    expect(mockPlatform.__kv.has(META(v2.id))).toBe(false);
    expect(listed()).not.toContain(v2.id);
  });

  it('(i) the undo runs while a wipe window is open: nothing is written back; with the window closed it is', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    const generation = AccountSecureStorage.getResetGeneration();
    const undo = {
      id: v2.id,
      priorListed: true,
      priorMetadata: '{"prior":true}',
      resetGeneration: generation,
    };

    // Closed window, same generation: the snapshot is put back and the id
    // stays listed.
    await AccountSecureStorage.removeAccountMetadataOnly(undo);
    expect(mockPlatform.__kv.get(META(v2.id))).toBe('{"prior":true}');
    expect(listed()).toContain(v2.id);

    // Open window, same generation: the wipe wins, nothing is written back.
    openWipeWindow();
    try {
      await AccountSecureStorage.removeAccountMetadataOnly(undo);
    } finally {
      closeWipeWindow();
    }
    expect(mockPlatform.__kv.has(META(v2.id))).toBe(false);
    expect(listed()).not.toContain(v2.id);
  });
});
