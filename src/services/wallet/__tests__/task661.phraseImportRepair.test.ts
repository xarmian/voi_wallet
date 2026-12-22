/**
 * Importing a phrase whose post-quantum account F is already in the wallet
 * with an empty key slot (a data restore without the secure store, or a
 * half-failed delete): the import puts the phrase's key back into F's slot
 * and reports it as a key restored, never as an account already present. A
 * slot that holds the key is left alone and reported as present; a slot that
 * holds anything else is never written. A record the phrase doesn't own (it
 * names another source, it is not post-quantum, or it is not the one record
 * there) keeps today's duplicate answer.
 *
 * SECURITY NOTE: throwaway algosdk keys only; storage is an in-memory Map.
 */

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  return {
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
      deleteItem: jest.fn(async (k: string) => {
        mockSecure.delete(k);
      }),
      getItemWithAuth: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItemWithAuth: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
    },
    storage: {
      getItem: jest.fn(async (k: string) =>
        mockKv.has(k) ? mockKv.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockKv.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        mockKv.delete(k);
      }),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach((k) => mockKv.delete(k));
      }),
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'phrase-import-repair-device' },
  };
});
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));
const mockStartScan = jest.fn(async (_t: unknown) => null);
jest.mock('@/services/wallet/postQuantumScan', () => ({
  startBackgroundSaltScan: (t: unknown) => mockStartScan(t),
  cancelBackgroundSaltScans: jest.fn(),
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { clearSessionSecurity } from '@/services/secure/sessionTeardown';
import * as falconKeys from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  POST_QUANTUM_REPAIR_LOCKED_COPY,
  POST_QUANTUM_REPAIR_SLOT_OCCUPIED_COPY,
  POST_QUANTUM_REPAIR_UNCONFIRMED_COPY,
  PostQuantumRefusedError,
  PostQuantumRepairUnconfirmedError,
  postQuantumAddressTakenCopy,
} from '@/services/secure/falcon/postQuantum';
import { WriteOutcomeUnknownError } from '@/services/secure/boundedWrites';
import {
  AccountExistsError,
  AccountMetadata,
  AccountType,
  FalconAccountMetadata,
  Wallet,
} from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { redactError } from '@/utils/logRedaction';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';
import { MultiAccountWalletService as Service } from '../index';
import { holdsUsableFalconKey } from '../ownKeyCustody';
import type { PhraseImportPlan, PhraseResolution } from '../phraseResolve';
import { importResolvedPhrase } from '../postQuantumRestore';

const WALLET_KEY = 'voi_wallet_metadata';
const SECRET_PREFIX = 'voi_account_secret_';

const internals = AccountSecureStorage as unknown as {
  decryptPrivateKey(encrypted: string): Promise<Uint8Array>;
  scheduleV2UpgradeAfterStore(ids: string[]): void;
};
const service = Service as unknown as {
  falconRecordForPhraseRepair(
    atAddress: AccountMetadata[],
    derivedAddress: string,
    standardAddress: string
  ): FalconAccountMetadata | null;
};

const wallet = (): Wallet => JSON.parse(mockKv.get(WALLET_KEY)!) as Wallet;
const slotKey = (id: string) => `${SECRET_PREFIX}${id}`;

async function storedKey(id: string): Promise<Uint8Array> {
  const payload = JSON.parse(mockSecure.get(slotKey(id))!) as {
    encryptedPrivateKey: string;
  };
  return internals.decryptPrivateKey(payload.encryptedPrivateKey);
}

interface Phrase {
  mnemonic: string;
  entropy: Uint8Array;
  /** The phrase's standard (ed25519) address. */
  A: string;
  /** The phrase's post-quantum address. */
  F: string;
}

function newPhrase(): Phrase {
  const kp = algosdk.generateAccount();
  const entropy = kp.sk.slice(0, 32);
  return {
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    entropy,
    A: kp.addr.toString(),
    F: falconKeys.deriveFalcon(entropy).address,
  };
}

function emptySlot(record: FalconAccountMetadata) {
  mockSecure.delete(slotKey(record.id));
  AccountSecureStorage.clearPrivateKeyCache();
}

/** F imported from its phrase (no recorded source), then its slot emptied. */
async function keylessImportedF(p: Phrase): Promise<FalconAccountMetadata> {
  const { account } = await Service.importFalconAccountFromMnemonic({
    mnemonic: p.mnemonic,
    label: 'My PQ',
  });
  emptySlot(account);
  return wallet().accounts.find((a) => a.id === account.id) as never;
}

const none = { status: 'no-state' as const };
const OFFER = {
  address: 'REKEYED_ADDRESS',
  authAddress: '',
  networkId: NetworkId.ALGORAND_MAINNET,
  networkName: 'Algorand',
  existsInWallet: false,
};

function resolution(p: Phrase, plan: PhraseImportPlan): PhraseResolution {
  return {
    standard: {
      address: p.A,
      byNetwork: {
        [NetworkId.VOI_MAINNET]: none,
        [NetworkId.ALGORAND_MAINNET]: none,
      },
    },
    postQuantum: {
      address: p.F,
      salt: 0,
      byNetwork: {
        [NetworkId.VOI_MAINNET]: none,
        [NetworkId.ALGORAND_MAINNET]: none,
      },
    },
    postQuantumUnavailable: false,
    discoveryFailed: false,
    rekeyedOffers: [{ ...OFFER, authAddress: p.F }],
    legacy: null,
    decision: { kind: 'import', plan, why: 'both-have-state' },
  } as PhraseResolution;
}

function importPhrase(
  p: Phrase,
  plan: PhraseImportPlan = 'both',
  backupVerified = false
) {
  return importResolvedPhrase({
    plan,
    mnemonic: p.mnemonic,
    backupVerified,
    resolution: resolution(p, plan),
    importers: {
      importStandard: (r) => Service.importStandardAccount(r),
      importPostQuantum: (r) => Service.importFalconAccountFromMnemonic(r),
      repairRekeyed: (r) => Service.repairRekeyedKeyFromPhrase(r),
    },
  });
}

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  mockSecure.clear();
  mockKv.clear();
  mockStartScan.mockClear();
  clearSessionSecurity();
  useRestoreNoticeStore.getState().dismiss();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(true);
  jest
    .spyOn(internals, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
  jest
    .spyOn(AccountSecureStorage, 'migrateAccountToV2')
    .mockResolvedValue(undefined as never);
  SessionKeyVault.set('123456', 'pin');
});

afterEach(() => {
  jest.restoreAllMocks();
  falconKeys.falconSelfTestHooks.record(true);
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
});

describe('phrase import with an empty post-quantum slot at F', () => {
  it("puts the phrase's key back and reports F as a key restored, with no scan", async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);
    await expect(holdsUsableFalconKey(record)).resolves.toBe(false);

    const result = await importPhrase(p);

    expect(result.added).toEqual([{ kind: 'standard', address: p.A }]);
    expect(result.keyRestored).toEqual([
      { kind: 'post-quantum', address: p.F },
    ]);
    expect(result.alreadyPresent).toEqual([]);
    expect(result.postQuantumFailed).toBeUndefined();
    const key = await storedKey(record.id);
    try {
      expect(falconKeys.deriveFalcon(key).address).toBe(p.F);
    } finally {
      key.fill(0);
    }
    await expect(holdsUsableFalconKey(record)).resolves.toBe(true);
    // Same record, unchanged: no second record for F.
    expect(wallet().accounts.filter((a) => a.address === p.F)).toEqual([
      record,
    ]);
    const notice = useRestoreNoticeStore.getState().notice!;
    expect(notice.added).toEqual(result.added);
    expect(notice.keyRestored).toEqual(result.keyRestored);
    expect(notice.alreadyPresent).toEqual([]);
    // F is in the wallet, so its rekeyed accounts are still offered.
    expect(notice.rekeyedOffers.map((o) => o.account.address)).toEqual([
      'REKEYED_ADDRESS',
    ]);
    expect(mockStartScan).not.toHaveBeenCalled();
  });

  it('counts a key restored as success when the standard account was already here', async () => {
    const p = newPhrase();
    const source = await Service.importStandardAccount({
      type: AccountType.STANDARD,
      mnemonic: p.mnemonic,
      label: 'Savings',
    });
    const { account: signer } = await Service.createFalconSignerFor(source.id);
    expect(signer.derivedFrom?.address).toBe(p.A);
    emptySlot(signer);

    const result = await importPhrase(p);

    expect(result.added).toEqual([]);
    expect(result.alreadyPresent).toEqual([{ kind: 'standard', address: p.A }]);
    expect(result.keyRestored).toEqual([
      { kind: 'post-quantum', address: p.F },
    ]);
    await expect(holdsUsableFalconKey(signer)).resolves.toBe(true);
    expect(mockStartScan).not.toHaveBeenCalled();
  });

  it('returns the record and the derived public key, marked repaired', async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);

    const imported = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
    });

    expect(imported.repaired).toBe(true);
    expect(imported.account).toEqual(record);
    expect(Buffer.from(imported.publicKey).toString('hex')).toBe(
      Buffer.from(falconKeys.deriveFalcon(p.entropy).publicKey).toString('hex')
    );
  });

  it.each([false, undefined])(
    'records verification after repair when the stored flag is %s',
    async (storedFlag) => {
      const p = newPhrase();
      const record = await keylessImportedF(p);
      expect(record.backupVerified).toBe(false);
      if (storedFlag === undefined) {
        const blob = wallet();
        delete (blob.accounts[0] as FalconAccountMetadata).backupVerified;
        mockKv.set(WALLET_KEY, JSON.stringify(blob));
      }
      const mark = jest.spyOn(Service, 'markBackupVerified');

      const imported = await Service.importFalconAccountFromMnemonic({
        mnemonic: p.mnemonic,
        backupVerified: true,
      });

      const committed = wallet().accounts.find((a) => a.id === record.id)!;
      expect(committed).toMatchObject({
        backupVerified: true,
        backupCreatedAt: expect.any(String),
      });
      expect(imported.account.backupVerified).toBe(true);
      expect(imported.account).toEqual(committed);
      expect(imported.repaired).toBe(true);
      expect(mark).toHaveBeenCalledTimes(1);
      expect(mark).toHaveBeenCalledWith(record.id, p.F);
      expect(imported.account).toBe(await mark.mock.results[0].value);
    }
  );

  it.each([false, undefined])(
    'leaves the wallet blob unchanged after repair with backupVerified %s',
    async (backupVerified) => {
      const p = newPhrase();
      const record = await keylessImportedF(p);
      const before = mockKv.get(WALLET_KEY);
      const mark = jest.spyOn(Service, 'markBackupVerified');

      const imported = await Service.importFalconAccountFromMnemonic({
        mnemonic: p.mnemonic,
        ...(backupVerified === undefined ? {} : { backupVerified }),
      });

      expect(imported.repaired).toBe(true);
      expect(imported.account).toEqual(record);
      expect(wallet().accounts[0]).toMatchObject({ backupVerified: false });
      expect(mockKv.get(WALLET_KEY)).toBe(before);
      expect(mark).not.toHaveBeenCalled();
      await expect(holdsUsableFalconKey(record)).resolves.toBe(true);
    }
  );

  it('does not mark an already verified record again after repair', async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);
    await Service.markBackupVerified(record.id, p.F);
    const before = mockKv.get(WALLET_KEY);
    const mark = jest.spyOn(Service, 'markBackupVerified');

    const imported = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
      backupVerified: true,
    });

    expect(imported.repaired).toBe(true);
    expect(imported.account.backupVerified).toBe(true);
    expect(mockKv.get(WALLET_KEY)).toBe(before);
    expect(mark).not.toHaveBeenCalled();
  });

  it('keeps the repaired key and warns with a redacted error if verification fails', async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);
    const before = mockKv.get(WALLET_KEY);
    const error = new Error(p.F);
    const mark = jest
      .spyOn(Service, 'markBackupVerified')
      .mockRejectedValueOnce(error);

    const imported = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
      backupVerified: true,
    });

    expect(imported.repaired).toBe(true);
    expect(imported.account).toEqual(record);
    expect(imported.account.backupVerified).toBe(false);
    expect(mockKv.get(WALLET_KEY)).toBe(before);
    await expect(holdsUsableFalconKey(record)).resolves.toBe(true);
    const key = await storedKey(record.id);
    try {
      expect(falconKeys.deriveFalcon(key).address).toBe(p.F);
    } finally {
      key.fill(0);
    }
    expect(mark).toHaveBeenCalledWith(record.id, p.F);
    expect(console.warn).toHaveBeenCalledWith(
      'Could not record the backup as verified after putting the post-quantum key back:',
      redactError(error)
    );
    const logged = JSON.stringify(jest.mocked(console.warn).mock.calls);
    expect(logged.includes(p.F)).toBe(false);
    expect(logged.includes(p.mnemonic)).toBe(false);
    const loggedError = jest.mocked(console.warn).mock.calls.at(-1)![1];
    expect(
      p.mnemonic
        .split(' ')
        .some((word) => loggedError.split(/\W+/).includes(word))
    ).toBe(false);
  });

  it('records verification for a repaired record through importResolvedPhrase', async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);

    const result = await importPhrase(p, 'post-quantum', true);

    expect(result.keyRestored).toEqual([
      { kind: 'post-quantum', address: p.F },
    ]);
    expect(wallet().accounts.find((a) => a.id === record.id)).toMatchObject({
      backupVerified: true,
      backupCreatedAt: expect.any(String),
    });
  });
});

describe('phrase import with F present and its slot not empty', () => {
  it('a slot holding the key is already present, and nothing is written', async () => {
    const p = newPhrase();
    const { account } = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
    });
    const before = mockSecure.get(slotKey(account.id));

    const result = await importPhrase(p);

    expect(result.added).toEqual([{ kind: 'standard', address: p.A }]);
    expect(result.alreadyPresent).toEqual([
      { kind: 'post-quantum', address: p.F },
    ]);
    expect(result.keyRestored).toEqual([]);
    expect(mockSecure.get(slotKey(account.id))).toBe(before);
    expect(mockStartScan).not.toHaveBeenCalled();
  });

  it('the service answers a slot holding the key with the duplicate error', async () => {
    const p = newPhrase();
    const { account } = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
    });
    const before = mockSecure.get(slotKey(account.id));

    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: p.mnemonic })
    ).rejects.toBeInstanceOf(AccountExistsError);
    expect(mockSecure.get(slotKey(account.id))).toBe(before);
  });

  it('does not verify or write a duplicate even with backupVerified true', async () => {
    const p = newPhrase();
    const { account } = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
    });
    const before = mockKv.get(WALLET_KEY);
    const keyBefore = mockSecure.get(slotKey(account.id));
    const mark = jest.spyOn(Service, 'markBackupVerified');

    await expect(
      Service.importFalconAccountFromMnemonic({
        mnemonic: p.mnemonic,
        backupVerified: true,
      })
    ).rejects.toBeInstanceOf(AccountExistsError);

    expect(wallet().accounts[0]).toMatchObject({ backupVerified: false });
    expect(mockKv.get(WALLET_KEY)).toBe(before);
    expect(mockSecure.get(slotKey(account.id))).toBe(keyBefore);
    expect(mark).not.toHaveBeenCalled();
  });

  it("a slot holding another key, or one that doesn't open, is a partial import; the slot is unchanged", async () => {
    const other = newPhrase();
    const { account: otherAccount } =
      await Service.importFalconAccountFromMnemonic({
        mnemonic: other.mnemonic,
      });
    const otherPayload = mockSecure.get(slotKey(otherAccount.id))!;

    for (const raw of [otherPayload, 'not a payload']) {
      mockKv.delete(WALLET_KEY);
      const p = newPhrase();
      const record = await keylessImportedF(p);
      mockSecure.set(slotKey(record.id), raw);
      AccountSecureStorage.clearPrivateKeyCache();

      const result = await importPhrase(p);

      expect(result.added).toEqual([{ kind: 'standard', address: p.A }]);
      expect(result.keyRestored).toEqual([]);
      expect(result.alreadyPresent).toEqual([]);
      expect(result.postQuantumFailed).toBe(
        POST_QUANTUM_REPAIR_SLOT_OCCUPIED_COPY
      );
      expect(mockSecure.get(slotKey(record.id))).toBe(raw);
    }
  });
});

describe('phrase import that repairs nothing', () => {
  it('a PIN set with the vault locked gives the locked copy and writes nothing', async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);
    SessionKeyVault.clear();

    const error = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PostQuantumRefusedError);
    expect((error as Error).message).toBe(POST_QUANTUM_REPAIR_LOCKED_COPY);
    expect(mockSecure.has(slotKey(record.id))).toBe(false);

    await expect(importPhrase(p, 'post-quantum')).rejects.toThrow(
      POST_QUANTUM_REPAIR_LOCKED_COPY
    );
    expect(mockSecure.has(slotKey(record.id))).toBe(false);
  });

  it('a write whose outcome is unknown gives the unconfirmed copy, as the rekey repair does', async () => {
    const p = newPhrase();
    await keylessImportedF(p);
    jest
      .spyOn(AccountSecureStorage, 'repairMissingKeyForRestore')
      .mockRejectedValue(new WriteOutcomeUnknownError(true, 'restore'));

    const error = await Service.importFalconAccountFromMnemonic({
      mnemonic: p.mnemonic,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PostQuantumRepairUnconfirmedError);
    expect((error as Error).message).toBe(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);
    const result = await importPhrase(p);
    expect(result.postQuantumFailed).toBe(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);
    expect(result.keyRestored).toEqual([]);
  });

  it('a record whose derivedFrom names another standard address keeps the duplicate error', async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);
    const blob = wallet();
    const index = blob.accounts.findIndex((a) => a.id === record.id);
    (blob.accounts[index] as FalconAccountMetadata).derivedFrom = {
      accountId: 'someone-else',
      address: newPhrase().A,
    };
    mockKv.set(WALLET_KEY, JSON.stringify(blob));
    const repair = jest.spyOn(
      AccountSecureStorage,
      'repairMissingKeyForRestore'
    );

    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: p.mnemonic })
    ).rejects.toThrow(
      new AccountExistsError('Account already exists in wallet')
    );
    const result = await importPhrase(p);

    expect(repair).not.toHaveBeenCalled();
    expect(mockSecure.has(slotKey(record.id))).toBe(false);
    // Today's answer: the record at F is post-quantum, so it reads as present.
    expect(result.alreadyPresent).toEqual([
      { kind: 'post-quantum', address: p.F },
    ]);
    expect(result.keyRestored).toEqual([]);
  });

  it('two records at F keep the duplicate error and write nothing', async () => {
    const p = newPhrase();
    const record = await keylessImportedF(p);
    const blob = wallet();
    blob.accounts.push({ ...record, id: 'second-at-f' });
    mockKv.set(WALLET_KEY, JSON.stringify(blob));
    const repair = jest.spyOn(
      AccountSecureStorage,
      'repairMissingKeyForRestore'
    );

    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: p.mnemonic })
    ).rejects.toBeInstanceOf(AccountExistsError);

    expect(repair).not.toHaveBeenCalled();
    expect(mockSecure.has(slotKey(record.id))).toBe(false);
    expect(mockSecure.has(slotKey('second-at-f'))).toBe(false);
  });

  it('a watch account at F keeps its copy', async () => {
    const p = newPhrase();
    await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: p.F,
      label: 'Watching',
    });
    const repair = jest.spyOn(
      AccountSecureStorage,
      'repairMissingKeyForRestore'
    );

    const result = await importPhrase(p);

    expect(repair).not.toHaveBeenCalled();
    expect(result.added).toEqual([{ kind: 'standard', address: p.A }]);
    expect(result.keyRestored).toEqual([]);
    expect(result.postQuantumFailed).toBe(
      postQuantumAddressTakenCopy(AccountType.WATCH)
    );
    expect(result.postQuantumFailed).toContain(
      'Remove that account, then import the phrase again'
    );
  });

  // The duplicate check and the repair both look F up by the address this
  // phrase derives, so a record at another address can't reach the repair
  // through the import. The guard that picks the record is checked directly.
  describe('the record the import repairs', () => {
    const falcon = (
      address: string,
      derivedFrom?: { accountId: string; address: string }
    ) =>
      ({
        id: 'pq',
        address,
        type: AccountType.FALCON,
        ...(derivedFrom ? { derivedFrom } : {}),
      }) as FalconAccountMetadata;

    it('is refused when the phrase derives another address, even with no derivedFrom', () => {
      const p = newPhrase();
      const other = newPhrase();
      expect(
        service.falconRecordForPhraseRepair([falcon(other.F)], p.F, p.A)
      ).toBeNull();
    });

    it('is the one post-quantum record at F, naming no source or this phrase', () => {
      const p = newPhrase();
      const own = falcon(p.F, { accountId: 'a', address: p.A });
      expect(service.falconRecordForPhraseRepair([own], p.F, p.A)).toBe(own);
      const bare = falcon(p.F);
      expect(service.falconRecordForPhraseRepair([bare], p.F, p.A)).toBe(bare);
    });

    it('is refused for another source, another kind, or two records', () => {
      const p = newPhrase();
      const foreign = falcon(p.F, { accountId: 'b', address: newPhrase().A });
      expect(
        service.falconRecordForPhraseRepair([foreign], p.F, p.A)
      ).toBeNull();
      const watch = {
        id: 'w',
        address: p.F,
        type: AccountType.WATCH,
      } as AccountMetadata;
      expect(service.falconRecordForPhraseRepair([watch], p.F, p.A)).toBeNull();
      expect(
        service.falconRecordForPhraseRepair(
          [falcon(p.F), { ...falcon(p.F), id: 'pq2' }],
          p.F,
          p.A
        )
      ).toBeNull();
    });
  });
});
