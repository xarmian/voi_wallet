// TASK-505: a restore puts the file's key back onto an account already on this
// device whose key slot reads empty, in place, under the device record's own
// id. A rekeyed record that owns its key also gets its missing metadata and
// account-list entry back when a PIN is set. Real AccountSecureStorage + wallet
// service + restoreAccounts + boot reconcile; only platform storage is in
// memory.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  const failing = new Set<string>();
  const writes: string[] = [];
  // Every general-storage set and remove, and the keys whose sets reject.
  const kvWrites: string[] = [];
  const failingKvWrites = new Set<string>();
  return {
    __secure: secure,
    __kv: kv,
    __failing: failing,
    __writes: writes,
    __kvWrites: kvWrites,
    __failingKvWrites: failingKvWrites,
    __reset: () => {
      secure.clear();
      kv.clear();
      failing.clear();
      writes.length = 0;
      kvWrites.length = 0;
      failingKvWrites.clear();
    },
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: async (k: string) => {
        if (failing.has(`secure:${k}`)) throw new Error('keychain read failed');
        return secure.has(k) ? secure.get(k)! : null;
      },
      setItem: async (k: string, v: string) => {
        writes.push(k);
        secure.set(k, v);
      },
      deleteItem: async (k: string) => {
        secure.delete(k);
      },
      getItemWithAuth: async (k: string) =>
        secure.has(k) ? secure.get(k)! : null,
    },
    storage: {
      getItem: async (k: string) => {
        if (failing.has(`kv:${k}`)) throw new Error('storage read failed');
        return kv.has(k) ? kv.get(k)! : null;
      },
      setItem: async (k: string, v: string) => {
        kvWrites.push(k);
        if (failingKvWrites.has(k)) throw new Error('storage write failed');
        kv.set(k, v);
      },
      removeItem: async (k: string) => {
        kvWrites.push(k);
        kv.delete(k);
      },
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'task505-device-idfv' },
  };
});

// Real key derivation, through Node's crypto. The pure-JS fallback is slow
// enough on a busy machine to run out the storage and test time limits.
jest.mock('react-native-quick-crypto', () => {
  const nodeCrypto = require('crypto');
  return { pbkdf2: nodeCrypto.pbkdf2, scrypt: nodeCrypto.scrypt };
});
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
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';
import { AccountType } from '@/types/wallet';
import { restoreAccounts } from '../restorers';
import {
  REMOVE_ADVICE,
  KEY_UNREADABLE_TEXT,
  buildRestoreReport,
} from '../restoreReport';
import type { BackupAccountData, RestoreResult } from '../types';

const PIN = '123456';
const SECRET = (id: string) => `voi_account_secret_${id}`;
const META = (id: string) => `voi_account_metadata_${id}`;
const WALLET_BLOB = 'voi_wallet_metadata';
const LIST = 'voi_account_list';
const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __failing: Set<string>;
  __writes: string[];
  __kvWrites: string[];
  __failingKvWrites: Set<string>;
  __reset: () => void;
};

function standard(id: string, kp = algosdk.generateAccount()) {
  const address = kp.addr.toString();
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
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    hasBackup: true,
  } as BackupAccountData;
}

/** A rekeyed record; with `keep` the file holds its retained (own) key. */
function rekeyed(id: string, kp: algosdk.Account, keep: boolean) {
  const record = {
    ...standard(id, kp),
    type: AccountType.REKEYED,
    authAddress: algosdk.generateAccount().addr.toString(),
  } as Record<string, unknown>;
  if (!keep) delete record.mnemonic;
  return record as unknown as BackupAccountData;
}

const asFileRecord = (record: BackupAccountData, id = 'file-9') =>
  ({ ...record, id }) as BackupAccountData;

async function publicHalfOf(id: string): Promise<string> {
  AccountSecureStorage.clearPrivateKeyCache();
  const key = await AccountSecureStorage.getPrivateKey(id);
  return Buffer.from(key.slice(32)).toString('hex');
}

function addDuplicateEntry(fromId: string, id: string) {
  const blob = JSON.parse(mockPlatform.__kv.get(WALLET_BLOB)!);
  const source = blob.accounts.find((a: { id: string }) => a.id === fromId);
  blob.accounts.push({ ...source, id });
  mockPlatform.__kv.set(WALLET_BLOB, JSON.stringify(blob));
}

function reportOf(records: RestoreResult['records']) {
  return buildRestoreReport({
    records,
    accountCount: 0,
    ledgerAccountCount: 0,
    standardAccountCount: 0,
    watchAccountCount: 0,
    rekeyedAccountCount: 0,
    remoteSignerAccountCount: 0,
    postQuantumAccountCount: 0,
    duplicateAccountsDropped: 0,
    freshDevice: false,
    settingsRestored: false,
    friendsCount: 0,
    friendsNotRestored: 0,
    remoteSignerSettingsRestored: false,
    pairedSignersNotRestored: 0,
  });
}

beforeEach(() => {
  mockPlatform.__reset();
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  jest.restoreAllMocks();
});

// Each test derives and checks several real keys.
jest.setTimeout(60_000);

describe('TASK-505: the key goes back under the device record', () => {
  it('a same-id file record: key-repaired, the wallet blob unchanged, the key reads', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    mockPlatform.__secure.delete(SECRET('dev-1'));
    const blobBefore = mockPlatform.__kv.get(WALLET_BLOB);

    const result = await restoreAccounts([{ ...dev }]);

    expect(result.records.map((r) => r.outcome)).toEqual(['key-repaired']);
    expect(result.records[0].deviceEntries).toBeUndefined();
    expect(mockPlatform.__kv.get(WALLET_BLOB)).toBe(blobBefore);
    expect(await publicHalfOf('dev-1')).toBe(dev.publicKey);
  });

  it('a file record under another id: repaired under the device id, nothing at the file id', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    mockPlatform.__secure.delete(SECRET('dev-1'));

    const result = await restoreAccounts([asFileRecord(dev)]);

    expect(result.records[0].outcome).toBe('key-repaired');
    expect(await publicHalfOf('dev-1')).toBe(dev.publicKey);
    expect(mockPlatform.__secure.has(SECRET('file-9'))).toBe(false);
    expect(mockPlatform.__kv.has(META('file-9'))).toBe(false);
  });

  it.each([
    ['a rekeyed file record', true],
    ['a standard file record', false],
  ] as const)(
    'a REKEYED device record with originalOwner, %s: repaired with its own key',
    async (_n, fileIsRekeyed) => {
      const kp = algosdk.generateAccount();
      const dev = rekeyed('dev-r', kp, true);
      await restoreAccounts([dev]);
      mockPlatform.__secure.delete(SECRET('dev-r'));

      const file = fileIsRekeyed
        ? asFileRecord(dev)
        : asFileRecord(standard('x', kp));
      const result = await restoreAccounts([file]);

      expect(result.records[0].outcome).toBe('key-repaired');
      expect(await publicHalfOf('dev-r')).toBe(dev.publicKey);
    }
  );
});

describe('TASK-505: records that keep the row they had', () => {
  it('a REKEYED device record without originalOwner: the unreadable row with the remove advice, nothing written', async () => {
    const kp = algosdk.generateAccount();
    await restoreAccounts([rekeyed('dev-r', kp, false)]);
    mockPlatform.__writes.length = 0;

    const result = await restoreAccounts([
      asFileRecord(rekeyed('x', kp, true)),
    ]);

    expect(result.records[0].outcome).toBe('device-key-unreadable');
    expect(result.records[0].deviceEntries).toBe(1);
    expect(reportOf(result.records).rows[0].text).toBe(
      `${KEY_UNREADABLE_TEXT} ${REMOVE_ADVICE}`
    );
    expect(mockPlatform.__writes).toEqual([]);
  });

  it('two device entries at the address: unchanged, nothing written', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    addDuplicateEntry('dev-1', 'dev-2');
    mockPlatform.__secure.delete(SECRET('dev-1'));
    mockPlatform.__writes.length = 0;

    const result = await restoreAccounts([asFileRecord(dev)]);

    expect(result.records[0].outcome).toBe('device-key-unreadable');
    expect(result.records[0].deviceEntries).toBe(2);
    expect(mockPlatform.__writes).toEqual([]);
  });

  it('the old-PIN path: no repair', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    mockPlatform.__secure.delete(SECRET('dev-1'));
    const repairSpy = jest.spyOn(
      AccountSecureStorage,
      'repairMissingKeyForRestore'
    );

    const result = await restoreAccounts([asFileRecord(dev)], {
      oldPinSession: { epoch: SessionKeyVault.currentEpoch() },
    });

    expect(result.records[0].outcome).toBe('device-key-unreadable');
    expect(repairSpy).not.toHaveBeenCalled();
    expect(mockPlatform.__secure.has(SECRET('dev-1'))).toBe(false);
  });
});

describe('TASK-505: failures around the repair', () => {
  it('a failure on the repair read only: the skipped row, and the next record is still added', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    mockPlatform.__secure.delete(SECRET('dev-1'));
    mockPlatform.__failing.add(`kv:${META('dev-1')}`);
    const next = standard('new-2');

    const result = await restoreAccounts([asFileRecord(dev), next]);

    expect(result.records.map((r) => r.outcome)).toEqual([
      'device-key-repair-skipped',
      'added',
    ]);
    expect(mockPlatform.__secure.has(SECRET('dev-1'))).toBe(false);
    expect(await publicHalfOf('new-2')).toBe(next.publicKey);
  });

  it('a later failure before the commit: the new account rolls back, the repair stays', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    mockPlatform.__secure.delete(SECRET('dev-1'));
    mockPlatform.__failing.add(`secure:${SECRET('new-3')}`);

    await expect(
      restoreAccounts([asFileRecord(dev), standard('new-2'), standard('new-3')])
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });

    expect(mockPlatform.__secure.has(SECRET('new-2'))).toBe(false);
    expect(await publicHalfOf('dev-1')).toBe(dev.publicKey);
  });

  it('the vault locks between the report read and the repair: AUTHENTICATION_REQUIRED, the slot stays empty', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    await AccountSecureStorage.setupPin(PIN, 'pin');
    SessionKeyVault.set(PIN, 'pin');
    mockPlatform.__secure.delete(SECRET('dev-1'));
    const original =
      AccountSecureStorage.inspectSlotForRestoreReport.bind(
        AccountSecureStorage
      );
    jest
      .spyOn(AccountSecureStorage, 'inspectSlotForRestoreReport')
      .mockImplementation(async (...args) => {
        const slot = await original(...args);
        SessionKeyVault.clear();
        return slot;
      });

    await expect(restoreAccounts([asFileRecord(dev)])).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });
    expect(mockPlatform.__secure.has(SECRET('dev-1'))).toBe(false);
  });
});

describe('TASK-505: after a repair', () => {
  it('restoring again: Already on this device', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    mockPlatform.__secure.delete(SECRET('dev-1'));
    await restoreAccounts([{ ...dev }]);

    const again = await restoreAccounts([{ ...dev }]);
    expect(again.records[0].outcome).toBe('already-present');
  });

  it('two overlapping restores run one after the other (the restore chain): one slot write', async () => {
    const dev = standard('dev-1');
    await restoreAccounts([dev]);
    mockPlatform.__secure.delete(SECRET('dev-1'));
    mockPlatform.__writes.length = 0;

    const [first, second] = await Promise.all([
      restoreAccounts([asFileRecord(dev)]),
      restoreAccounts([asFileRecord(dev)]),
    ]);

    expect(first.records[0].outcome).toBe('key-repaired');
    expect(second.records[0].outcome).toBe('kept-device-record');
    expect(mockPlatform.__writes.filter((k) => k === SECRET('dev-1'))).toEqual([
      SECRET('dev-1'),
    ]);
  });

  it('the boot reconcile prunes nothing', async () => {
    const dev = standard('dev-1');
    const keep = standard('keep-1');
    await restoreAccounts([dev, keep]);
    mockPlatform.__secure.delete(SECRET('dev-1'));
    await restoreAccounts([asFileRecord(dev)]);
    const slot = mockPlatform.__secure.get(SECRET('dev-1'));

    SessionKeyVault.clear();
    AccountSecureStorage.clearPrivateKeyCache();
    const result = await reconcileCrossStoreHalfState();

    expect(result.phantomAccountsPruned).toEqual([]);
    expect(mockPlatform.__secure.get(SECRET('dev-1'))).toBe(slot);
    const blob = JSON.parse(mockPlatform.__kv.get(WALLET_BLOB)!);
    expect(blob.accounts.map((a: { id: string }) => a.id).sort()).toEqual([
      'dev-1',
      'keep-1',
    ]);
  });
});

describe('a REKEYED device record that owns its key, with its metadata or list entry missing', () => {
  const OTHERS = ['keep-1', 'keep-2'];
  const list = () => JSON.parse(mockPlatform.__kv.get(LIST)!) as string[];
  const newRekeyed = () => rekeyed('dev-r', algosdk.generateAccount(), true);

  /** `dev` and two other accounts on the device, `dev` without its key. */
  async function seed(dev: BackupAccountData, options: { pin: boolean }) {
    await restoreAccounts([dev, ...OTHERS.map((id) => standard(id))]);
    if (options.pin) {
      await AccountSecureStorage.setupPin(PIN, 'pin');
      SessionKeyVault.set(PIN, 'pin');
    }
    mockPlatform.__secure.delete(SECRET(dev.id));
  }
  function dropRecord(id: string, metadata = true, listEntry = true) {
    if (metadata) mockPlatform.__kv.delete(META(id));
    if (listEntry) {
      mockPlatform.__kv.set(
        LIST,
        JSON.stringify(list().filter((other) => other !== id))
      );
    }
  }

  function forgetWrites() {
    mockPlatform.__writes.length = 0;
    mockPlatform.__kvWrites.length = 0;
  }
  /** Neither store is written, and neither ends up different. */
  async function expectNothingWritten(act: () => Promise<void>) {
    const secure = new Map(mockPlatform.__secure);
    const kv = new Map(mockPlatform.__kv);
    forgetWrites();
    await act();
    expect(mockPlatform.__writes).toEqual([]);
    expect(mockPlatform.__kvWrites).toEqual([]);
    expect(mockPlatform.__secure).toEqual(secure);
    expect(mockPlatform.__kv).toEqual(kv);
  }
  /** Metadata, list entry and key of `dev`; the list holds each id once. */
  async function expectWholeRecord(
    dev: BackupAccountData,
    added: string[] = []
  ) {
    expect(JSON.parse(mockPlatform.__kv.get(META(dev.id))!)).toMatchObject({
      accountId: dev.id,
      address: dev.address,
    });
    expect(list().sort()).toEqual([dev.id, ...OTHERS, ...added].sort());
    expect(await publicHalfOf(dev.id)).toBe(dev.publicKey);
  }

  /**
   * Replaces the one PIN read that follows the slot read of the report: the
   * read at the start of the restore and all later ones are real.
   */
  function replacePinReadBeforeRepair(read: () => Promise<boolean>) {
    const reached = jest.fn();
    const inspect =
      AccountSecureStorage.inspectSlotForRestoreReport.bind(
        AccountSecureStorage
      );
    const pinRead = jest.spyOn(AccountSecureStorage, 'hasPinStrict');
    jest
      .spyOn(AccountSecureStorage, 'inspectSlotForRestoreReport')
      .mockImplementation(async (...args) => {
        const slot = await inspect(...args);
        pinRead.mockImplementationOnce(() => {
          reached();
          return read();
        });
        return slot;
      });
    return reached;
  }

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    // The background re-wrap would write after a restore has returned.
    jest
      .spyOn(AccountSecureStorage, 'scheduleV2UpgradeAfterStore')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('with a PIN set', () => {
    it.each([
      ['the metadata and the list entry', true, true],
      ['only the metadata', true, false],
      ['only the list entry', false, true],
    ] as const)(
      '%s missing: put back with the key, the wallet blob unchanged',
      async (_n, metadata, listEntry) => {
        const dev = newRekeyed();
        await seed(dev, { pin: true });
        dropRecord('dev-r', metadata, listEntry);
        const blobBefore = mockPlatform.__kv.get(WALLET_BLOB);

        const result = await restoreAccounts([{ ...dev }]);

        expect(result.records.map((r) => r.outcome)).toEqual(['key-repaired']);
        expect(result.records[0].deviceEntries).toBeUndefined();
        expect(mockPlatform.__kv.get(WALLET_BLOB)).toBe(blobBefore);
        await expectWholeRecord(dev);
      }
    );

    it('a STANDARD file record under another id: repaired under the device id, nothing at the file id', async () => {
      const kp = algosdk.generateAccount();
      const dev = rekeyed('dev-r', kp, true);
      await seed(dev, { pin: true });
      dropRecord('dev-r');

      const result = await restoreAccounts([asFileRecord(standard('x', kp))]);

      expect(result.records[0].outcome).toBe('key-repaired');
      await expectWholeRecord(dev);
      expect(mockPlatform.__secure.has(SECRET('file-9'))).toBe(false);
      expect(mockPlatform.__kv.has(META('file-9'))).toBe(false);
    });

    it("after the repair, a PIN change re-wraps the key and it still reads as this account's", async () => {
      const dev = newRekeyed();
      await seed(dev, { pin: true });
      dropRecord('dev-r');
      const result = await restoreAccounts([{ ...dev }]);
      expect(result.records[0].outcome).toBe('key-repaired');
      // Wrapped under the PIN, so only a re-wrap carries it to the new one.
      await expect(
        AccountSecureStorage.migrateAccountToV2('dev-r', PIN)
      ).resolves.toBe('MIGRATED');
      const wrapped = mockPlatform.__secure.get(SECRET('dev-r'));

      await AccountSecureStorage.changePin(PIN, '654321');
      SessionKeyVault.clear();
      SessionKeyVault.set('654321', 'pin');

      expect(mockPlatform.__secure.get(SECRET('dev-r'))).not.toBe(wrapped);
      await expectWholeRecord(dev);
    });

    it.each([
      ['another address', { address: standard('x').address }],
      ['another account id', { accountId: 'keep-1' }],
    ])(
      'metadata that names %s: the unreadable row, nothing written',
      async (_n, change) => {
        const dev = newRekeyed();
        await seed(dev, { pin: true });
        const metadata = JSON.parse(mockPlatform.__kv.get(META('dev-r'))!);
        mockPlatform.__kv.set(
          META('dev-r'),
          JSON.stringify({ ...metadata, ...change })
        );
        dropRecord('dev-r', false, true);

        await expectNothingWritten(async () => {
          const result = await restoreAccounts([{ ...dev }]);
          expect(result.records[0].outcome).toBe('device-key-unreadable');
        });
      }
    );

    it.each([
      ['an airgap account', { type: AccountType.REMOTE_SIGNER }],
      ['a rekeyed account without its own key', { originalOwner: false }],
    ])(
      'the wallet record became %s after the restore read it: no key, nothing written',
      async (_n, change) => {
        const dev = newRekeyed();
        await seed(dev, { pin: true });
        dropRecord('dev-r');
        const inspect =
          AccountSecureStorage.inspectSlotForRestoreReport.bind(
            AccountSecureStorage
          );
        const changed = jest.fn();
        jest
          .spyOn(AccountSecureStorage, 'inspectSlotForRestoreReport')
          .mockImplementation(async (...args) => {
            const slot = await inspect(...args);
            const blob = JSON.parse(mockPlatform.__kv.get(WALLET_BLOB)!);
            const index = blob.accounts.findIndex(
              (a: { id: string }) => a.id === 'dev-r'
            );
            blob.accounts[index] = { ...blob.accounts[index], ...change };
            mockPlatform.__kv.set(WALLET_BLOB, JSON.stringify(blob));
            changed();
            return slot;
          });
        forgetWrites();

        const result = await restoreAccounts([{ ...dev }]);

        expect(changed).toHaveBeenCalledTimes(1);
        expect(result.records[0].outcome).toBe('device-key-unreadable');
        expect(mockPlatform.__writes).toEqual([]);
        expect(mockPlatform.__kvWrites).toEqual([]);
        expect(mockPlatform.__secure.has(SECRET('dev-r'))).toBe(false);
        expect(mockPlatform.__kv.has(META('dev-r'))).toBe(false);
        expect(list()).toEqual(OTHERS);
      }
    );

    it('the metadata write rejects: the skipped row and no key, and a later restore repairs', async () => {
      const dev = newRekeyed();
      await seed(dev, { pin: true });
      dropRecord('dev-r');
      mockPlatform.__failingKvWrites.add(META('dev-r'));
      forgetWrites();

      const refused = await restoreAccounts([{ ...dev }]);

      expect(refused.records[0].outcome).toBe('device-key-repair-skipped');
      expect(refused.records[0].deviceEntries).toBeUndefined();
      expect(mockPlatform.__writes).not.toContain(SECRET('dev-r'));
      expect(mockPlatform.__secure.has(SECRET('dev-r'))).toBe(false);
      expect(list()).toEqual(OTHERS);

      mockPlatform.__failingKvWrites.clear();
      const again = await restoreAccounts([{ ...dev }]);

      expect(again.records[0].outcome).toBe('key-repaired');
      await expectWholeRecord(dev);
    });

    it('the PIN read before the repair rejects: the skipped row, no repair, and the next record is still added', async () => {
      const dev = newRekeyed();
      await seed(dev, { pin: true });
      dropRecord('dev-r');
      const repairSpy = jest.spyOn(
        AccountSecureStorage,
        'repairMissingKeyForRestore'
      );
      const reached = replacePinReadBeforeRepair(async () => {
        throw new Error('keychain read failed');
      });
      const next = standard('new-2');
      forgetWrites();

      const result = await restoreAccounts([{ ...dev }, next]);

      expect(reached).toHaveBeenCalledTimes(1);
      expect(result.records.map((r) => r.outcome)).toEqual([
        'device-key-repair-skipped',
        'added',
      ]);
      expect(repairSpy).not.toHaveBeenCalled();
      expect(mockPlatform.__writes).not.toContain(SECRET('dev-r'));
      expect(mockPlatform.__kvWrites).not.toContain(META('dev-r'));
      expect(list().sort()).toEqual([...OTHERS, 'new-2'].sort());
      expect(await publicHalfOf('new-2')).toBe(next.publicKey);
    });

    it('the PIN read before the repair never settles: the skipped row after 5 seconds, no repair, nothing written', async () => {
      const dev = newRekeyed();
      await seed(dev, { pin: true });
      dropRecord('dev-r');
      const repairSpy = jest.spyOn(
        AccountSecureStorage,
        'repairMissingKeyForRestore'
      );
      const reached = replacePinReadBeforeRepair(
        () => new Promise<boolean>(() => {})
      );
      jest.useFakeTimers();

      await expectNothingWritten(async () => {
        const settled = jest.fn();
        const restoring = restoreAccounts([{ ...dev }]);
        void restoring.then(settled, settled);
        for (let i = 0; i < 50 && reached.mock.calls.length === 0; i++) {
          await jest.advanceTimersByTimeAsync(0);
        }
        expect(reached).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(4999);
        expect(settled).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);

        const result = await restoring;
        expect(result.records[0].outcome).toBe('device-key-repair-skipped');
      });
      expect(repairSpy).not.toHaveBeenCalled();
    });

    it('a later account in the same file is added: the list holds both ids and every other, each once', async () => {
      const dev = newRekeyed();
      await seed(dev, { pin: true });
      dropRecord('dev-r');
      const next = standard('new-2');

      const result = await restoreAccounts([{ ...dev }, next]);

      expect(result.records.map((r) => r.outcome)).toEqual([
        'key-repaired',
        'added',
      ]);
      await expectWholeRecord(dev, ['new-2']);
      expect(await publicHalfOf('new-2')).toBe(next.publicKey);
    });

    it.each([
      ['with a key', AccountType.STANDARD],
      ['without one (watch)', AccountType.WATCH],
    ] as const)(
      'a later failure before the commit: a new account %s is undone, the repaired record stays whole',
      async (_n, type) => {
        const dev = newRekeyed();
        await seed(dev, { pin: true });
        dropRecord('dev-r');
        const added = { ...standard('new-2'), type } as BackupAccountData;
        if (type === AccountType.WATCH) delete added.mnemonic;
        const blobBefore = mockPlatform.__kv.get(WALLET_BLOB);
        forgetWrites();
        mockPlatform.__failing.add(`secure:${SECRET('new-3')}`);

        await expect(
          restoreAccounts([{ ...dev }, added, standard('new-3')])
        ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });

        // It was stored before the failure, so its absence is the undo.
        expect(mockPlatform.__kvWrites).toContain(META('new-2'));
        expect(mockPlatform.__writes.includes(SECRET('new-2'))).toBe(
          type === AccountType.STANDARD
        );
        expect(mockPlatform.__secure.has(SECRET('new-2'))).toBe(false);
        expect(mockPlatform.__kv.has(META('new-2'))).toBe(false);
        expect(mockPlatform.__kv.get(WALLET_BLOB)).toBe(blobBefore);
        await expectWholeRecord(dev);
      }
    );

    it('a STANDARD device record: the unreadable row as before, nothing written', async () => {
      const dev = standard('dev-1');
      await seed(dev, { pin: true });
      dropRecord('dev-1');

      await expectNothingWritten(async () => {
        const result = await restoreAccounts([{ ...dev }]);
        expect(result.records[0].outcome).toBe('device-key-unreadable');
        expect(result.records[0].deviceEntries).toBe(1);
      });
    });

    it('the boot reconcile after the repair prunes nothing', async () => {
      const dev = newRekeyed();
      await seed(dev, { pin: true });
      dropRecord('dev-r');
      const restored = await restoreAccounts([{ ...dev }]);
      expect(restored.records[0].outcome).toBe('key-repaired');
      const slot = mockPlatform.__secure.get(SECRET('dev-r'));

      SessionKeyVault.clear();
      AccountSecureStorage.clearPrivateKeyCache();
      const result = await reconcileCrossStoreHalfState();

      expect(result).toMatchObject({
        ran: true,
        orphanSecretsDeleted: [],
        orphanSecretsQuarantined: [],
        phantomAccountsPruned: [],
      });
      expect(mockPlatform.__secure.get(SECRET('dev-r'))).toBe(slot);
      SessionKeyVault.set(PIN, 'pin');
      await expectWholeRecord(dev);
    });
  });

  describe('with no PIN set', () => {
    it('neither missing: the key goes back and the record is not written', async () => {
      const dev = newRekeyed();
      await seed(dev, { pin: false });
      forgetWrites();

      const result = await restoreAccounts([{ ...dev }]);

      expect(result.records[0].outcome).toBe('key-repaired');
      expect(mockPlatform.__kvWrites).not.toContain(META('dev-r'));
      expect(mockPlatform.__kvWrites).not.toContain(LIST);
      await expectWholeRecord(dev);
    });

    it.each([
      ['the metadata and the list entry', true, true],
      ['only the metadata', true, false],
      ['only the list entry', false, true],
    ] as const)(
      '%s missing: the unreadable row as before, nothing written',
      async (_n, metadata, listEntry) => {
        const dev = newRekeyed();
        await seed(dev, { pin: false });
        dropRecord('dev-r', metadata, listEntry);

        await expectNothingWritten(async () => {
          const result = await restoreAccounts([{ ...dev }]);
          expect(result.records[0].outcome).toBe('device-key-unreadable');
          expect(result.records[0].deviceEntries).toBe(1);
        });
      }
    );
  });
});
