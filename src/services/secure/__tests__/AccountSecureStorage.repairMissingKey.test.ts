// TASK-505: a restore puts the backup's key back into the empty secret slot of
// an account already on this device. The repair reads strictly first (every
// read bounded, any failure writes nothing), writes only the secret, and then
// reads the slot back: only a key that derives to the record's own address
// counts as repaired. Nothing it writes is ever deleted. Real
// AccountSecureStorage; only platform storage is in memory.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  const failing = new Set<string>();
  const hanging = new Set<string>();
  const reads: string[] = [];
  const writes: { key: string; value: string }[] = [];
  // How the NEXT secret-slot set behaves; it falls back to 'normal' after one.
  const nextSet = {
    mode: 'normal' as
      'normal' | 'hang' | 'substitute' | 'land-then-reject' | 'reject',
    substitute: '',
    held: [] as (() => void)[],
  };
  // Every plain-storage set and remove, and how the NEXT set of a key behaves
  // ('normal' again after it). `after` runs once that set has settled.
  const kvWrites: { key: string; value: string | null }[] = [];
  const nextKv = new Map<
    string,
    {
      mode: 'normal' | 'reject' | 'hang' | 'substitute';
      substitute?: string;
      after?: () => void;
    }
  >();
  const kvHeld: (() => void)[] = [];
  const read = (scope: string, map: Map<string, string>, k: string) => {
    reads.push(`${scope}:${k}`);
    if (failing.has(`${scope}:${k}`))
      return Promise.reject(new Error('read failed'));
    if (hanging.has(`${scope}:${k}`))
      return new Promise<string | null>(() => {});
    return Promise.resolve(map.has(k) ? map.get(k)! : null);
  };
  return {
    __secure: secure,
    __kv: kv,
    __failing: failing,
    __hanging: hanging,
    __reads: reads,
    __writes: writes,
    __nextSet: nextSet,
    __kvWrites: kvWrites,
    __nextKv: nextKv,
    __kvHeld: kvHeld,
    __reset: () => {
      kvWrites.length = 0;
      nextKv.clear();
      secure.clear();
      kv.clear();
      failing.clear();
      hanging.clear();
      reads.length = 0;
      writes.length = 0;
      nextSet.mode = 'normal';
      nextSet.substitute = '';
    },
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: (k: string) => read('secure', secure, k),
      setItem: (k: string, v: string) => {
        writes.push({ key: k, value: v });
        const mode = k.startsWith('voi_account_secret_')
          ? nextSet.mode
          : 'normal';
        if (mode !== 'normal') nextSet.mode = 'normal';
        if (mode === 'hang') {
          return new Promise<void>((resolve) => {
            nextSet.held.push(() => {
              secure.set(k, v);
              resolve();
            });
          });
        }
        if (mode === 'substitute') secure.set(k, nextSet.substitute);
        else if (mode !== 'reject') secure.set(k, v);
        if (mode === 'land-then-reject' || mode === 'reject')
          return Promise.reject(new Error('keychain write failed'));
        return Promise.resolve();
      },
      deleteItem: async (k: string) => {
        secure.delete(k);
      },
      getItemWithAuth: async (k: string) =>
        secure.has(k) ? secure.get(k)! : null,
    },
    storage: {
      getItem: (k: string) => read('kv', kv, k),
      setItem: async (k: string, v: string) => {
        kvWrites.push({ key: k, value: v });
        const next = nextKv.get(k);
        nextKv.delete(k);
        if (next?.mode === 'reject') throw new Error('storage write failed');
        if (next?.mode === 'hang') {
          return new Promise<void>((resolve) => {
            kvHeld.push(() => {
              kv.set(k, v);
              resolve();
            });
          });
        }
        kv.set(k, next?.mode === 'substitute' ? next.substitute! : v);
        next?.after?.();
      },
      removeItem: async (k: string) => {
        kvWrites.push({ key: k, value: null });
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

import algosdk from 'algosdk';
import * as platform from '@/platform';
import {
  AccountSecureStorage,
  VaultChangedDuringReadError,
} from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';
import { WriteOutcomeUnknownError } from '../boundedWrites';
import { deriveFalcon } from '../falcon/falconKeys';
import { runFalconSelfTest } from '../falcon/selfTest';
import { AccountType, ResetRacedError } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';

const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __failing: Set<string>;
  __hanging: Set<string>;
  __reads: string[];
  __writes: { key: string; value: string }[];
  __nextSet: {
    mode: 'normal' | 'hang' | 'substitute' | 'land-then-reject' | 'reject';
    substitute: string;
    held: (() => void)[];
  };
  __kvWrites: { key: string; value: string | null }[];
  __nextKv: Map<
    string,
    {
      mode: 'normal' | 'reject' | 'hang' | 'substitute';
      substitute?: string;
      after?: () => void;
    }
  >;
  __kvHeld: (() => void)[];
  __reset: () => void;
};

const PIN = '123456';
const SECRET = (id: string) => `voi_account_secret_${id}`;
const LEGACY = (id: string) => `voi_account_${id}`;
const META = (id: string) => `voi_account_metadata_${id}`;
const LIST = 'voi_account_list';
const PENDING = 'voi_pending_account_creates';
const UNKNOWN = 'voi_unknown_secure_writes';
const TOMBSTONE = 'voi_secure_wiped';

const internals = AccountSecureStorage as unknown as {
  unknownJournalDesired: unknown;
  boundedSecureSet(
    key: string,
    value: string,
    verifier: 'nonce' | 'presence',
    attempt?: string
  ): Promise<void>;
  boundedStorageSet(key: string, value: string): Promise<void>;
  encryptPrivateKey(key: Uint8Array): Promise<string>;
  scheduleV2UpgradeAfterStore(ids: string[]): void;
  secureResetGeneration: number;
};

let seq = 0;
function makeAccount(
  type: AccountType = AccountType.STANDARD,
  extra: Record<string, unknown> = {}
) {
  const id = `acct-${++seq}`;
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
    type,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: now,
    importedAt: now,
    lastUsed: now,
    mnemonic: '',
    hasBackup: false,
    backupVerified: false,
    ...extra,
  } as unknown as AccountMetadata;
  return { id, address, publicKey, meta, sk: kp.sk };
}
type Acct = ReturnType<typeof makeAccount>;

const gen = () => AccountSecureStorage.getResetGeneration();

async function seedKeyed(a: Acct) {
  const token = await AccountSecureStorage.storeAccountForCreation(
    a.meta,
    Uint8Array.from(a.sk),
    gen()
  );
  await AccountSecureStorage.commitPendingCreate(a.id, token);
}

/** An account whose record, metadata and list entry exist but whose slot is empty. */
async function seedPhantom(a: Acct) {
  await seedKeyed(a);
  mockPlatform.__secure.delete(SECRET(a.id));
}

function repair(
  a: Acct,
  options: {
    sk?: Uint8Array;
    creationGen?: number;
    stillListed?: () => Promise<boolean>;
    recreate?: boolean;
  } = {}
) {
  return AccountSecureStorage.repairMissingKeyForRestore(
    a.meta,
    options.sk ?? Uint8Array.from(a.sk),
    options.creationGen ?? gen(),
    options.stillListed ?? (async () => true),
    ...(options.recreate ? [{ recreateMissingRecord: true }] : [])
  );
}

function snapshot() {
  return {
    secure: new Map(mockPlatform.__secure),
    kv: new Map(mockPlatform.__kv),
  };
}
function changedKeys(before: ReturnType<typeof snapshot>): string[] {
  const out: string[] = [];
  for (const [scope, was, now] of [
    ['secure', before.secure, mockPlatform.__secure],
    ['kv', before.kv, mockPlatform.__kv],
  ] as const) {
    for (const k of new Set([...was.keys(), ...now.keys()])) {
      if (was.get(k) !== now.get(k)) out.push(`${scope}:${k}`);
    }
  }
  return out.sort();
}
const slotWrites = (id: string) =>
  mockPlatform.__writes.filter((w) => w.key === SECRET(id));

async function publicHalfOf(id: string): Promise<string> {
  const key = await AccountSecureStorage.getPrivateKey(id);
  return Buffer.from(key.slice(32)).toString('hex');
}

beforeEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  mockPlatform.__reset();
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  internals.unknownJournalDesired = undefined;
});

afterEach(async () => {
  for (const land of mockPlatform.__nextSet.held.splice(0)) land();
  for (const land of mockPlatform.__kvHeld.splice(0)) land();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  jest.useRealTimers();
});

describe('TASK-505 repairMissingKeyForRestore: the repair', () => {
  it.each([
    ['STANDARD', AccountType.STANDARD, {}],
    [
      'REKEYED with originalOwner',
      AccountType.REKEYED,
      { originalOwner: true, canSign: false },
    ],
  ] as const)(
    'an empty %s slot is repaired: only the slot changes and the key reads back',
    async (_name, type, extra) => {
      const a = makeAccount(type, {
        ...extra,
        ...(type === AccountType.REKEYED
          ? { authAddress: algosdk.generateAccount().addr.toString() }
          : {}),
      });
      await seedPhantom(a);
      const before = snapshot();

      await expect(repair(a)).resolves.toEqual({ kind: 'repaired' });

      expect(changedKeys(before)).toEqual([`secure:${SECRET(a.id)}`]);
      const stored = JSON.parse(mockPlatform.__secure.get(SECRET(a.id))!);
      expect(stored.accountId).toBe(a.id);
      expect(typeof stored.encryptedPrivateKey).toBe('string');
      expect(stored.encryptedPrivateKey.split(':')).toHaveLength(4);
      expect(stored.blobs).toBeUndefined();
      expect(stored.authMethod).toBe('biometric');
      expect(await publicHalfOf(a.id)).toBe(a.publicKey);
    }
  );

  it('with a PIN and the vault unlocked: repaired, and the key reads under the vault', async () => {
    const a = makeAccount();
    await seedKeyed(a);
    await AccountSecureStorage.setupPin(PIN, 'pin');
    SessionKeyVault.set(PIN, 'pin');
    mockPlatform.__secure.delete(SECRET(a.id));

    await expect(repair(a)).resolves.toEqual({ kind: 'repaired' });

    expect(
      JSON.parse(mockPlatform.__secure.get(SECRET(a.id))!).authMethod
    ).toBe('pin');
    await expect(
      AccountSecureStorage.inspectSecretSlot(a.id, a.address, 'ed25519')
    ).resolves.toMatchObject({ state: 'key-matches' });
  });

  it('with a PIN and the vault locked: throws, nothing written', async () => {
    const a = makeAccount();
    await seedKeyed(a);
    await AccountSecureStorage.setupPin(PIN, 'pin');
    SessionKeyVault.clear();
    mockPlatform.__secure.delete(SECRET(a.id));
    const before = snapshot();
    mockPlatform.__writes.length = 0;

    await expect(repair(a)).rejects.toBeInstanceOf(VaultChangedDuringReadError);

    expect(changedKeys(before)).toEqual([]);
    expect(mockPlatform.__writes).toEqual([]);
  });
});

describe('TASK-505 repairMissingKeyForRestore: an occupied slot is never written', () => {
  const other = () => makeAccount();
  it.each([
    ['key-matches', 'key-matches', async (_a: Acct) => {}],
    [
      'key-other',
      'key-other',
      async (a: Acct) => {
        const b = other();
        await seedKeyed(b);
        mockPlatform.__secure.set(
          SECRET(a.id),
          mockPlatform.__secure.get(SECRET(b.id))!
        );
      },
    ],
    [
      'corrupt JSON',
      'occupied-unreadable',
      async (a: Acct) => {
        mockPlatform.__secure.set(SECRET(a.id), 'not json');
      },
    ],
    [
      'a legacy blob, no tombstone',
      'occupied-unreadable',
      async (a: Acct) => {
        mockPlatform.__secure.delete(SECRET(a.id));
        mockPlatform.__secure.set(LEGACY(a.id), '{"legacy":true}');
      },
    ],
    [
      'a legacy blob behind a wipe tombstone',
      'occupied-unreadable',
      async (a: Acct) => {
        mockPlatform.__secure.delete(SECRET(a.id));
        mockPlatform.__secure.set(LEGACY(a.id), '{"legacy":true}');
        mockPlatform.__kv.set(TOMBSTONE, '1');
      },
    ],
    [
      'a v2 payload that does not open',
      'occupied-unreadable',
      async (a: Acct) => {
        mockPlatform.__secure.set(
          SECRET(a.id),
          JSON.stringify({
            accountId: a.id,
            encryptedPrivateKey: '',
            authMethod: 'pin',
            version: 2,
            blobs: [{ v: 2, bogus: true }],
          })
        );
      },
    ],
  ] as const)(
    '%s: not-empty, storage byte-identical',
    async (_n, state, arrange) => {
      const a = makeAccount();
      await seedKeyed(a);
      await arrange(a);
      const before = snapshot();
      mockPlatform.__writes.length = 0;

      await expect(repair(a)).resolves.toEqual({ kind: 'not-empty', state });

      expect(changedKeys(before)).toEqual([]);
      expect(mockPlatform.__writes).toEqual([]);
    }
  );
});

describe('TASK-505 repairMissingKeyForRestore: a read that fails or hangs writes nothing', () => {
  const reads: [string, (id: string) => string][] = [
    ['the PIN credential', () => 'secure:voi_wallet_pin'],
    ['the account metadata', (id) => `kv:${META(id)}`],
    ['the account list', () => `kv:${LIST}`],
    ['the pending-creates journal', () => `kv:${PENDING}`],
    ['the unknown-write journal', () => `kv:${UNKNOWN}`],
    ['the primary slot', (id) => `secure:${SECRET(id)}`],
    ['the wipe tombstone', () => `kv:${TOMBSTONE}`],
    ['the legacy slot', (id) => `secure:${LEGACY(id)}`],
  ];

  it.each(reads)('%s read fails: skipped', async (_n, keyOf) => {
    const a = makeAccount();
    await seedPhantom(a);
    const before = snapshot();
    mockPlatform.__writes.length = 0;
    mockPlatform.__failing.add(keyOf(a.id));

    await expect(repair(a)).resolves.toEqual({ kind: 'skipped' });

    expect(mockPlatform.__writes).toEqual([]);
    expect(changedKeys(before)).toEqual([]);
  });

  it.each(reads)(
    '%s read hangs: skipped once the bound fires',
    async (_n, keyOf) => {
      const a = makeAccount();
      await seedPhantom(a);
      mockPlatform.__writes.length = 0;
      jest.useFakeTimers();
      mockPlatform.__hanging.add(keyOf(a.id));

      const result = repair(a);
      await jest.advanceTimersByTimeAsync(20000);

      await expect(result).resolves.toEqual({ kind: 'skipped' });
      expect(mockPlatform.__writes).toEqual([]);
    }
  );

  it('the wallet re-read (stillListed) throws or hangs: skipped', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__writes.length = 0;
    await expect(
      repair(a, {
        stillListed: async () => {
          throw new Error('blob read failed');
        },
      })
    ).resolves.toEqual({ kind: 'skipped' });

    jest.useFakeTimers();
    const hung = repair(a, { stillListed: () => new Promise(() => {}) });
    await jest.advanceTimersByTimeAsync(20000);
    await expect(hung).resolves.toEqual({ kind: 'skipped' });
    expect(mockPlatform.__writes).toEqual([]);
  });
});

describe('TASK-505 repairMissingKeyForRestore: an unresolved write for the slot', () => {
  const entry = (key: string) => ({
    key,
    op: 'set',
    verifier: 'nonce',
    attempt: 'a1',
    sessionId: 'an-earlier-session',
    at: 1,
  });

  it.each([
    ['the primary key', SECRET],
    ['the legacy key', LEGACY],
  ] as const)('an unknown-journal entry for %s: skipped', async (_n, keyOf) => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__kv.set(
      UNKNOWN,
      JSON.stringify({ [keyOf(a.id)]: entry(keyOf(a.id)) })
    );
    mockPlatform.__writes.length = 0;

    await expect(repair(a)).resolves.toEqual({ kind: 'skipped' });
    expect(mockPlatform.__writes).toEqual([]);
  });

  it('a hung set this process still tracks (journal entry gone): skipped', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    jest.useFakeTimers();
    mockPlatform.__nextSet.mode = 'hang';
    const hung = internals.boundedSecureSet(SECRET(a.id), 'x', 'nonce', 'n1');
    const outcome = expect(hung).rejects.toBeInstanceOf(
      WriteOutcomeUnknownError
    );
    await jest.advanceTimersByTimeAsync(5001);
    await outcome;
    // Only the in-memory record is left to see.
    mockPlatform.__kv.delete(UNKNOWN);
    internals.unknownJournalDesired = undefined;
    mockPlatform.__writes.length = 0;

    const result = repair(a);
    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ kind: 'skipped' });
    expect(mockPlatform.__writes).toEqual([]);
  });

  it('a pending-creates entry for the id: skipped', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__kv.set(PENDING, JSON.stringify({ [a.id]: 't99' }));
    mockPlatform.__writes.length = 0;

    await expect(repair(a)).resolves.toEqual({ kind: 'skipped' });
    expect(mockPlatform.__writes).toEqual([]);
  });
});

describe('TASK-505 repairMissingKeyForRestore: records it does not repair', () => {
  it.each([
    [
      'the metadata is missing',
      (a: Acct) => mockPlatform.__kv.delete(META(a.id)),
    ],
    [
      'the metadata names another address',
      (a: Acct) => {
        const meta = JSON.parse(mockPlatform.__kv.get(META(a.id))!);
        meta.address = algosdk.generateAccount().addr.toString();
        mockPlatform.__kv.set(META(a.id), JSON.stringify(meta));
      },
    ],
    [
      'the id is not in the account list',
      () => mockPlatform.__kv.set(LIST, JSON.stringify(['someone-else'])),
    ],
  ] as const)('%s: not-eligible', async (_n, arrange) => {
    const a = makeAccount();
    await seedPhantom(a);
    arrange(a);
    mockPlatform.__writes.length = 0;

    await expect(repair(a)).resolves.toEqual({ kind: 'not-eligible' });
    expect(mockPlatform.__writes).toEqual([]);
  });

  it('the wallet no longer lists it (stillListed false): not-eligible', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__writes.length = 0;

    await expect(
      repair(a, { stillListed: async () => false })
    ).resolves.toEqual({ kind: 'not-eligible' });
    expect(mockPlatform.__writes).toEqual([]);
  });

  it.each([
    [AccountType.WATCH, {}],
    [
      AccountType.LEDGER,
      { deviceId: 'l1', derivationIndex: 0, derivationPath: "44'/283'/0'/0/0" },
    ],
    [
      AccountType.REMOTE_SIGNER,
      { signerDeviceId: 's1', pairedAt: new Date().toISOString() },
    ],
    [
      AccountType.REKEYED,
      { authAddress: 'AUTH', originalOwner: false, canSign: false },
    ],
  ] as const)(
    'a %s record: not-eligible, no slot read',
    async (type, extra) => {
      const a = makeAccount(type, extra);
      await AccountSecureStorage.storeAccountMetadataForCreation(a.meta, gen());
      const inspect = jest.spyOn(AccountSecureStorage, 'inspectSecretSlot');
      mockPlatform.__reads.length = 0;
      mockPlatform.__writes.length = 0;

      await expect(repair(a)).resolves.toEqual({ kind: 'not-eligible' });

      expect(inspect).not.toHaveBeenCalled();
      expect(mockPlatform.__reads).not.toContain(`secure:${SECRET(a.id)}`);
      expect(mockPlatform.__writes).toEqual([]);
    }
  );

  it("a key that is not the account's own: skipped, nothing written", async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__writes.length = 0;

    await expect(
      repair(a, { sk: algosdk.generateAccount().sk })
    ).resolves.toEqual({ kind: 'skipped' });
    expect(mockPlatform.__writes).toEqual([]);
  });

  it('a reset ran since the restore began: ResetRacedError, nothing written', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__writes.length = 0;

    await expect(repair(a, { creationGen: gen() + 1 })).rejects.toBeInstanceOf(
      ResetRacedError
    );
    expect(mockPlatform.__writes).toEqual([]);
  });

  it('the vault epoch moves while the slot is read: VaultChangedDuringReadError, nothing written', async () => {
    const a = makeAccount();
    await seedKeyed(a);
    await AccountSecureStorage.setupPin(PIN, 'pin');
    SessionKeyVault.set(PIN, 'pin');
    mockPlatform.__secure.delete(SECRET(a.id));
    const original =
      AccountSecureStorage.inspectSecretSlot.bind(AccountSecureStorage);
    jest
      .spyOn(AccountSecureStorage, 'inspectSecretSlot')
      .mockImplementation(async (...args) => {
        const slot = await original(...args);
        SessionKeyVault.set(PIN, 'pin'); // unlocked again, a new epoch
        return slot;
      });
    mockPlatform.__writes.length = 0;

    await expect(repair(a)).rejects.toBeInstanceOf(VaultChangedDuringReadError);
    expect(mockPlatform.__writes).toEqual([]);
    expect(mockPlatform.__secure.has(SECRET(a.id))).toBe(false);
  });
});

describe('TASK-505 repairMissingKeyForRestore: the write and its read-back', () => {
  it("the set hangs: WriteOutcomeUnknownError in the restore's context", async () => {
    const a = makeAccount();
    await seedPhantom(a);
    jest.useFakeTimers();
    mockPlatform.__nextSet.mode = 'hang';

    const caught = repair(a).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(5001);
    const error = await caught;

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((error as WriteOutcomeUnknownError).context).toBe('restore');
  });

  it('the set stores something that does not open: unconfirmed, and it is not deleted', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__nextSet.mode = 'substitute';
    mockPlatform.__nextSet.substitute = 'garbage';

    await expect(repair(a)).resolves.toEqual({ kind: 'unconfirmed' });
    expect(mockPlatform.__secure.get(SECRET(a.id))).toBe('garbage');
  });

  it("the set lands but reads back as another account's key: unconfirmed, and it is not deleted", async () => {
    const a = makeAccount();
    const b = makeAccount();
    await seedPhantom(a);
    await seedKeyed(b);
    const othersKey = mockPlatform.__secure.get(SECRET(b.id))!;
    mockPlatform.__nextSet.mode = 'substitute';
    mockPlatform.__nextSet.substitute = othersKey;

    await expect(repair(a)).resolves.toEqual({ kind: 'unconfirmed' });
    expect(mockPlatform.__secure.get(SECRET(a.id))).toBe(othersKey);
    await expect(
      AccountSecureStorage.inspectSecretSlot(a.id, a.address, 'ed25519')
    ).resolves.toMatchObject({ state: 'key-other' });
  });

  it('the set lands and then rejects: the read-back finds the key, repaired', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__nextSet.mode = 'land-then-reject';

    await expect(repair(a)).resolves.toEqual({ kind: 'repaired' });
    expect(await publicHalfOf(a.id)).toBe(a.publicKey);
  });

  it('the set rejects without landing: the slot reads empty, skipped', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__nextSet.mode = 'reject';

    await expect(repair(a)).resolves.toEqual({ kind: 'skipped' });
    expect(mockPlatform.__secure.has(SECRET(a.id))).toBe(false);
  });
});

describe('TASK-505 repairMissingKeyForRestore: queued behind another key mutation', () => {
  it('behind a same-id storeAccount: key-matches, and that write is the one that stays', async () => {
    const a = makeAccount();
    await seedPhantom(a);
    mockPlatform.__writes.length = 0;

    const store = AccountSecureStorage.storeAccount(
      a.meta,
      Uint8Array.from(a.sk)
    );
    const repaired = repair(a);
    await store;

    await expect(repaired).resolves.toEqual({
      kind: 'not-empty',
      state: 'key-matches',
    });
    const writes = slotWrites(a.id);
    expect(writes).toHaveLength(1);
    expect(mockPlatform.__secure.get(SECRET(a.id))).toBe(writes[0].value);
    expect(JSON.parse(writes[0].value).writeNonce).toEqual(expect.any(String));
  });

  it('behind a deleteAccount: not-eligible, the slot stays empty', async () => {
    const a = makeAccount();
    await seedPhantom(a);

    const del = AccountSecureStorage.deleteAccount(a.id);
    const repaired = repair(a);
    await del;

    await expect(repaired).resolves.toEqual({ kind: 'not-eligible' });
    expect(mockPlatform.__secure.has(SECRET(a.id))).toBe(false);
    expect(slotWrites(a.id)).toHaveLength(1); // the seed only
  });
});

describe('repairMissingKeyForRestore with recreateMissingRecord', () => {
  const rekeyedAccount = () =>
    makeAccount(AccountType.REKEYED, {
      originalOwner: true,
      canSign: false,
      label: 'Rekeyed',
      authAddress: algosdk.generateAccount().addr.toString(),
    });
  const OTHERS = ['other-1', 'other-2'];
  const list = () => JSON.parse(mockPlatform.__kv.get(LIST)!) as string[];
  const metadataOf = (id: string) =>
    JSON.parse(mockPlatform.__kv.get(META(id))!);

  /** A PIN set, the vault unlocked, two other accounts listed, nothing for `a`. */
  async function withPin() {
    await AccountSecureStorage.setupPin(PIN, 'pin');
    SessionKeyVault.set(PIN, 'pin');
    mockPlatform.__kv.set(LIST, JSON.stringify(OTHERS));
  }
  /** What storeAccount writes for `a`, without its key. */
  async function storeRecord(a: Acct, parts: ('metadata' | 'list')[]) {
    const listBefore = mockPlatform.__kv.get(LIST)!;
    await AccountSecureStorage.storeAccountMetadataForCreation(a.meta, gen());
    if (!parts.includes('metadata')) mockPlatform.__kv.delete(META(a.id));
    if (!parts.includes('list')) mockPlatform.__kv.set(LIST, listBefore);
  }
  function forgetWrites() {
    mockPlatform.__writes.length = 0;
    mockPlatform.__kvWrites.length = 0;
  }
  async function expectNothingWritten(
    act: () => Promise<unknown>
  ): Promise<void> {
    const before = snapshot();
    forgetWrites();
    await act();
    expect(changedKeys(before)).toEqual([]);
    expect(mockPlatform.__writes).toEqual([]);
    expect(mockPlatform.__kvWrites).toEqual([]);
  }
  async function expectKeyReads(a: Acct) {
    await expect(
      AccountSecureStorage.inspectSecretSlot(a.id, a.address, 'ed25519')
    ).resolves.toEqual({ state: 'key-matches', vault: 'unlocked' });
  }
  const recreate = (a: Acct, options: Parameters<typeof repair>[1] = {}) =>
    repair(a, { ...options, recreate: true });

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest
      .spyOn(internals, 'scheduleV2UpgradeAfterStore')
      .mockImplementation(() => {});
  });

  /** The address as an algosdk Address object serializes: its bytes by index. */
  const objectAddress = (address: string) =>
    JSON.parse(
      JSON.stringify({ publicKey: algosdk.decodeAddress(address).publicKey })
    );

  describe('a slot that already holds the key says so, whatever else is wrong', () => {
    it.each([
      [
        'the metadata names another address',
        (a: Acct) =>
          mockPlatform.__kv.set(
            META(a.id),
            JSON.stringify({ accountId: a.id, address: 'someone else' })
          ),
      ],
      [
        'a pending-creates entry for the id',
        (a: Acct) =>
          mockPlatform.__kv.set(PENDING, JSON.stringify({ [a.id]: 't99' })),
      ],
      ['a corrupt account list', () => mockPlatform.__kv.set(LIST, 'not json')],
    ] as const)('%s: key-matches, nothing written', async (_n, arrange) => {
      const a = rekeyedAccount();
      await withPin();
      await seedKeyed(a);
      arrange(a);

      await expectNothingWritten(() =>
        expect(recreate(a)).resolves.toEqual({
          kind: 'not-empty',
          state: 'key-matches',
        })
      );
    });
  });

  describe('metadata that stores the address as an object', () => {
    it('of this address: it is this record, and is left as it is', async () => {
      const a = rekeyedAccount();
      await withPin();
      await storeRecord(a, ['metadata', 'list']);
      const old = JSON.stringify({
        ...metadataOf(a.id),
        address: objectAddress(a.address),
      });
      mockPlatform.__kv.set(META(a.id), old);

      await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });

      expect(mockPlatform.__kv.get(META(a.id))).toBe(old);
      await expectKeyReads(a);
    });

    it.each([
      [
        'another address',
        () => objectAddress(algosdk.generateAccount().addr.toString()),
      ],
      ['too few bytes', () => ({ publicKey: { '0': 1 } })],
      ['no bytes', () => ({ publicKey: null })],
    ] as const)('of %s: not-eligible, nothing written', async (_n, address) => {
      const a = rekeyedAccount();
      await withPin();
      await storeRecord(a, ['metadata', 'list']);
      mockPlatform.__kv.set(
        META(a.id),
        JSON.stringify({ ...metadataOf(a.id), address: address() })
      );

      await expectNothingWritten(() =>
        expect(recreate(a)).resolves.toEqual({ kind: 'not-eligible' })
      );
    });
  });

  describe('puts back what is absent, then the key', () => {
    it('metadata and list entry both absent: both are recreated, and the other ids keep their order', async () => {
      const a = rekeyedAccount();
      await withPin();
      // What a normal store of this record writes, to compare with.
      await storeRecord(a, ['metadata', 'list']);
      const stored = metadataOf(a.id);
      mockPlatform.__kv.delete(META(a.id));
      mockPlatform.__kv.set(LIST, JSON.stringify(OTHERS));
      const before = snapshot();
      forgetWrites();

      await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });

      expect(changedKeys(before)).toEqual(
        [`kv:${LIST}`, `kv:${META(a.id)}`, `secure:${SECRET(a.id)}`].sort()
      );
      expect(list()).toEqual([...OTHERS, a.id]);
      expect(metadataOf(a.id)).toEqual({
        ...stored,
        lastAccessed: expect.any(String),
      });
      expect(stored).toMatchObject({
        accountId: a.id,
        address: a.address,
        authMethod: 'pin',
        publicData: { label: 'Rekeyed' },
      });
      // Metadata first, then the list, then the key.
      expect(mockPlatform.__kvWrites.map((w) => w.key)).toEqual([
        META(a.id),
        LIST,
      ]);
      expect(slotWrites(a.id)).toHaveLength(1);
      await expectKeyReads(a);
    });

    it('only the metadata absent: the list is not written', async () => {
      const a = rekeyedAccount();
      await withPin();
      await storeRecord(a, ['list']);
      forgetWrites();

      await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });

      expect(mockPlatform.__kvWrites.map((w) => w.key)).toEqual([META(a.id)]);
      expect(metadataOf(a.id)).toMatchObject({
        accountId: a.id,
        address: a.address,
      });
      expect(list()).toEqual([...OTHERS, a.id]);
      await expectKeyReads(a);
    });

    it('only the list entry absent: the metadata is not written', async () => {
      const a = rekeyedAccount();
      await withPin();
      await storeRecord(a, ['metadata']);
      const metadata = mockPlatform.__kv.get(META(a.id));
      forgetWrites();

      await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });

      expect(mockPlatform.__kvWrites.map((w) => w.key)).toEqual([LIST]);
      expect(mockPlatform.__kv.get(META(a.id))).toBe(metadata);
      expect(list()).toEqual([...OTHERS, a.id]);
      await expectKeyReads(a);
    });

    it('no list stored at all: the list becomes this id alone', async () => {
      const a = rekeyedAccount();
      await withPin();
      mockPlatform.__kv.delete(LIST);

      await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });

      expect(list()).toEqual([a.id]);
      await expectKeyReads(a);
    });

    it('both present: only the key is written', async () => {
      const a = rekeyedAccount();
      await withPin();
      await storeRecord(a, ['metadata', 'list']);
      const before = snapshot();

      await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });

      expect(changedKeys(before)).toEqual([`secure:${SECRET(a.id)}`]);
    });

    it("after a repair, a PIN change re-wraps the key and it still reads as this account's", async () => {
      const a = rekeyedAccount();
      await withPin();
      mockPlatform.__kv.delete(LIST);
      await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });
      // Wrapped under the PIN, so only a re-wrap carries it to the new one.
      await expect(
        AccountSecureStorage.migrateAccountToV2(a.id, PIN)
      ).resolves.toBe('MIGRATED');
      const wrapped = mockPlatform.__secure.get(SECRET(a.id));
      expect(JSON.parse(wrapped!).blobs).toHaveLength(1);

      await AccountSecureStorage.changePin(PIN, '654321');
      SessionKeyVault.clear();
      SessionKeyVault.set('654321', 'pin');
      AccountSecureStorage.clearPrivateKeyCache();

      expect(mockPlatform.__secure.get(SECRET(a.id))).not.toBe(wrapped);
      await expectKeyReads(a);
    });
  });

  describe('what is there and does not match is left alone', () => {
    it.each([
      [
        'metadata for another address',
        (a: Acct) =>
          mockPlatform.__kv.set(
            META(a.id),
            JSON.stringify({
              ...metadataOf(a.id),
              address: algosdk.generateAccount().addr.toString(),
            })
          ),
      ],
      [
        'metadata for another account id',
        (a: Acct) =>
          mockPlatform.__kv.set(
            META(a.id),
            JSON.stringify({ ...metadataOf(a.id), accountId: 'other-1' })
          ),
      ],
      [
        "metadata that doesn't parse",
        (a: Acct) => mockPlatform.__kv.set(META(a.id), '{not json'),
      ],
      [
        'metadata that parses to null',
        (a: Acct) => mockPlatform.__kv.set(META(a.id), 'null'),
      ],
      [
        'metadata that is an empty string',
        (a: Acct) => mockPlatform.__kv.set(META(a.id), ''),
      ],
    ])('%s: not-eligible, no writes', async (_name, arrange) => {
      for (const parts of [['metadata', 'list'], ['metadata']] as const) {
        const a = rekeyedAccount();
        mockPlatform.__reset();
        await withPin();
        await storeRecord(a, [...parts]);
        arrange(a);
        await expectNothingWritten(() =>
          expect(recreate(a)).resolves.toEqual({ kind: 'not-eligible' })
        );
      }
    });

    it.each([
      ['an empty string', ''],
      ['not JSON', '["other-1"'],
      ['not a list', '{"other-1":true}'],
      ['a list with an entry that is no id', '["other-1",""]'],
    ])('a list that is %s: skipped, no writes', async (_name, raw) => {
      const a = rekeyedAccount();
      await withPin();
      mockPlatform.__kv.set(LIST, raw);
      await expectNothingWritten(() =>
        expect(recreate(a)).resolves.toEqual({ kind: 'skipped' })
      );
    });

    it.each([
      [
        'this key',
        'key-matches',
        async (a: Acct) => {
          await seedKeyed(a);
          mockPlatform.__kv.delete(META(a.id));
          mockPlatform.__kv.set(LIST, JSON.stringify(OTHERS));
        },
      ],
      [
        'another key',
        'key-other',
        async (a: Acct) => {
          const b = makeAccount();
          await seedKeyed(b);
          mockPlatform.__secure.set(
            SECRET(a.id),
            mockPlatform.__secure.get(SECRET(b.id))!
          );
        },
      ],
      [
        "something that doesn't open",
        'occupied-unreadable',
        async (a: Acct) => {
          mockPlatform.__secure.set(SECRET(a.id), 'not json');
        },
      ],
      [
        'only a legacy blob',
        'occupied-unreadable',
        async (a: Acct) => {
          mockPlatform.__secure.set(LEGACY(a.id), '{"legacy":true}');
        },
      ],
    ] as const)(
      'a slot holding %s: not-empty, and neither the metadata nor the list is written',
      async (_name, state, arrange) => {
        const a = rekeyedAccount();
        await withPin();
        await arrange(a);
        await expectNothingWritten(() =>
          expect(recreate(a)).resolves.toEqual({ kind: 'not-empty', state })
        );
      }
    );
  });

  describe('an unresolved write on the metadata key or the list key', () => {
    const KEYS = [
      ['the metadata key', META],
      ['the list key', () => LIST],
    ] as const;

    it.each(KEYS)(
      'a journal entry for %s: skipped, no writes',
      async (_name, keyOf) => {
        const a = rekeyedAccount();
        await withPin();
        mockPlatform.__kv.set(
          UNKNOWN,
          JSON.stringify({
            [keyOf(a.id)]: {
              key: keyOf(a.id),
              op: 'delete',
              verifier: 'presence',
              attempt: 'd1',
              sessionId: 'an-earlier-session',
              at: 1,
            },
          })
        );
        internals.unknownJournalDesired = undefined;
        await expectNothingWritten(() =>
          expect(recreate(a)).resolves.toEqual({ kind: 'skipped' })
        );
      }
    );

    it.each(KEYS)(
      'a set of %s this process still tracks: skipped, no writes',
      async (_name, keyOf) => {
        const a = rekeyedAccount();
        await withPin();
        // Nothing here has to be written, so only the check can refuse it.
        await storeRecord(a, ['metadata', 'list']);
        const key = keyOf(a.id);
        jest.useFakeTimers();
        mockPlatform.__nextKv.set(key, { mode: 'hang' });
        const hung = internals.boundedStorageSet(key, 'late');
        const outcome = expect(hung).rejects.toBeInstanceOf(
          WriteOutcomeUnknownError
        );
        await jest.advanceTimersByTimeAsync(5001);
        await outcome;
        // Only the in-memory record is left to see.
        mockPlatform.__kv.delete(UNKNOWN);
        internals.unknownJournalDesired = undefined;

        await expectNothingWritten(async () => {
          const result = recreate(a);
          await jest.advanceTimersByTimeAsync(1);
          await expect(result).resolves.toEqual({ kind: 'skipped' });
        });
      }
    );
  });

  describe('a metadata or list write that does not succeed', () => {
    const KEYS = [
      ['metadata', META, []],
      ['list', () => LIST, ['metadata']],
    ] as const;

    it.each(KEYS)(
      'the %s write rejects: skipped, no key written; the next call repairs',
      async (_name, keyOf, written) => {
        const a = rekeyedAccount();
        await withPin();
        forgetWrites();
        mockPlatform.__nextKv.set(keyOf(a.id), { mode: 'reject' });

        await expect(recreate(a)).resolves.toEqual({ kind: 'skipped' });

        expect(mockPlatform.__writes).toEqual([]);
        expect(list()).toEqual(OTHERS);
        // What was recreated before the failure stays.
        expect(mockPlatform.__kv.has(META(a.id))).toBe(
          (written as readonly string[]).includes('metadata')
        );

        await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });
        expect(list()).toEqual([...OTHERS, a.id]);
        await expectKeyReads(a);
      }
    );

    it.each(KEYS)(
      'the %s write hangs: skipped, no key written; once it settles the next call repairs',
      async (_name, keyOf) => {
        const a = rekeyedAccount();
        await withPin();
        forgetWrites();
        jest.useFakeTimers();
        mockPlatform.__nextKv.set(keyOf(a.id), { mode: 'hang' });

        const first = recreate(a);
        await jest.advanceTimersByTimeAsync(20000);
        await expect(first).resolves.toEqual({ kind: 'skipped' });
        expect(mockPlatform.__writes).toEqual([]);
        expect(list()).toEqual(OTHERS);

        // While it can still land, nothing is written.
        const blocked = recreate(a);
        await jest.advanceTimersByTimeAsync(20000);
        await expect(blocked).resolves.toEqual({ kind: 'skipped' });
        expect(mockPlatform.__writes).toEqual([]);

        for (const land of mockPlatform.__kvHeld.splice(0)) land();
        await jest.advanceTimersByTimeAsync(1);
        const again = recreate(a);
        await jest.advanceTimersByTimeAsync(1000);
        await expect(again).resolves.toEqual({ kind: 'repaired' });
        expect(list()).toEqual([...OTHERS, a.id]);
        await expectKeyReads(a);
      }
    );

    it.each([
      ['after the metadata write', ['metadata']],
      ['after the list write', ['metadata', 'list']],
    ] as const)(
      'the app stopped %s: the next call repairs',
      async (_name, parts) => {
        const a = rekeyedAccount();
        await withPin();
        await storeRecord(a, [...parts]);
        expect(mockPlatform.__secure.has(SECRET(a.id))).toBe(false);

        await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });
        expect(list()).toEqual([...OTHERS, a.id]);
        await expectKeyReads(a);
      }
    );
  });

  describe('the read-back before the key', () => {
    const readBackCases: [
      string,
      (a: Acct) => [string, { mode: 'substitute'; substitute: string }],
    ][] = [
      [
        'the metadata names another address',
        (a) => [
          META(a.id),
          {
            mode: 'substitute',
            substitute: JSON.stringify({
              accountId: a.id,
              address: algosdk.generateAccount().addr.toString(),
            }),
          },
        ],
      ],
      [
        "the metadata doesn't parse",
        (a) => [META(a.id), { mode: 'substitute', substitute: '{' }],
      ],
      [
        'the list lacks this id',
        () => [
          LIST,
          { mode: 'substitute', substitute: JSON.stringify(OTHERS) },
        ],
      ],
      [
        'the list lacks another id',
        (a) => [
          LIST,
          {
            mode: 'substitute',
            substitute: JSON.stringify([OTHERS[0], a.id]),
          },
        ],
      ],
      [
        "the list doesn't parse",
        () => [LIST, { mode: 'substitute', substitute: '' }],
      ],
    ];
    it.each(readBackCases)(
      '%s: skipped, no key written',
      async (_name, arrange) => {
        const a = rekeyedAccount();
        await withPin();
        forgetWrites();
        const [key, next] = arrange(a);
        mockPlatform.__nextKv.set(key, next);

        await expect(recreate(a)).resolves.toEqual({ kind: 'skipped' });

        // Both were written, and what was written stays.
        expect(mockPlatform.__kvWrites.map((w) => w.key)).toEqual([
          META(a.id),
          LIST,
        ]);
        expect(mockPlatform.__kv.get(key)).toBe(next.substitute);
        expect(mockPlatform.__writes).toEqual([]);
      }
    );

    it.each([
      ['the metadata read fails', META, '__failing'],
      ['the list read fails', () => LIST, '__failing'],
      ['the metadata read hangs', META, '__hanging'],
      ['the list read hangs', () => LIST, '__hanging'],
    ] as const)('%s: skipped, no key written', async (_name, keyOf, how) => {
      const a = rekeyedAccount();
      await withPin();
      forgetWrites();
      jest.useFakeTimers();
      // The list is the last write before the read-back.
      mockPlatform.__nextKv.set(LIST, {
        mode: 'normal',
        after: () => mockPlatform[how].add(`kv:${keyOf(a.id)}`),
      });

      const result = recreate(a);
      await jest.advanceTimersByTimeAsync(20000);

      await expect(result).resolves.toEqual({ kind: 'skipped' });
      expect(mockPlatform.__kvWrites).toHaveLength(2);
      expect(mockPlatform.__writes).toEqual([]);
    });
  });

  describe('the PIN, the vault and a reset', () => {
    it.each([
      ['both absent', []],
      ['both present', ['metadata', 'list']],
    ] as const)('no PIN, %s: skipped, no writes', async (_name, parts) => {
      const a = rekeyedAccount();
      mockPlatform.__kv.set(LIST, JSON.stringify(OTHERS));
      await storeRecord(a, [...parts]);
      await expectNothingWritten(() =>
        expect(recreate(a)).resolves.toEqual({ kind: 'skipped' })
      );
    });

    it('the vault locked: VaultChangedDuringReadError, no writes', async () => {
      const a = rekeyedAccount();
      await withPin();
      SessionKeyVault.clear();
      await expectNothingWritten(() =>
        expect(recreate(a)).rejects.toBeInstanceOf(VaultChangedDuringReadError)
      );
    });

    const between: [string, (act: () => void) => void][] = [
      [
        'as the list is written',
        (act) =>
          mockPlatform.__nextKv.set(LIST, { mode: 'normal', after: act }),
      ],
      [
        'as the key is encrypted',
        (act) => {
          const encrypt = internals.encryptPrivateKey.bind(internals);
          jest
            .spyOn(internals, 'encryptPrivateKey')
            .mockImplementation(async (key) => {
              const out = await encrypt(key);
              act();
              return out;
            });
        },
      ],
    ];
    it.each(between)(
      'a reset %s: ResetRacedError, no key written',
      async (_name, when) => {
        const a = rekeyedAccount();
        await withPin();
        forgetWrites();
        when(() => {
          internals.secureResetGeneration += 1;
        });

        await expect(recreate(a)).rejects.toBeInstanceOf(ResetRacedError);
        expect(mockPlatform.__writes).toEqual([]);
      }
    );

    it.each(between)(
      'the vault locks %s: VaultChangedDuringReadError, no key written; the next call repairs',
      async (_name, when) => {
        const a = rekeyedAccount();
        await withPin();
        forgetWrites();
        when(() => SessionKeyVault.clear());

        await expect(recreate(a)).rejects.toBeInstanceOf(
          VaultChangedDuringReadError
        );
        expect(mockPlatform.__writes).toEqual([]);

        jest.mocked(internals.encryptPrivateKey).mockRestore?.();
        SessionKeyVault.set(PIN, 'pin');
        await expect(recreate(a)).resolves.toEqual({ kind: 'repaired' });
        await expectKeyReads(a);
      }
    );

    it('the vault locks and unlocks again before the key is written: VaultChangedDuringReadError', async () => {
      const a = rekeyedAccount();
      await withPin();
      forgetWrites();
      mockPlatform.__nextKv.set(LIST, {
        mode: 'normal',
        after: () => {
          SessionKeyVault.clear();
          SessionKeyVault.set(PIN, 'pin');
        },
      });

      await expect(recreate(a)).rejects.toBeInstanceOf(
        VaultChangedDuringReadError
      );
      expect(mockPlatform.__writes).toEqual([]);
    });
  });

  describe('any other record ignores the option', () => {
    const records: [string, () => Promise<Acct>][] = [
      ['STANDARD', async () => makeAccount()],
      [
        'REKEYED with originalOwner false',
        async () =>
          makeAccount(AccountType.REKEYED, {
            originalOwner: false,
            canSign: false,
            authAddress: 'AUTH',
          }),
      ],
      [
        'REKEYED without originalOwner',
        async () =>
          makeAccount(AccountType.REKEYED, {
            canSign: false,
            authAddress: 'AUTH',
          }),
      ],
      [
        'FALCON',
        async () => {
          expect((await runFalconSelfTest()).ok).toBe(true);
          const a = makeAccount(AccountType.FALCON);
          const sk = a.sk.slice(0, 32);
          const { address } = deriveFalcon(sk);
          return { ...a, sk, address, meta: { ...a.meta, address } as never };
        },
      ],
    ];
    it.each(records)('%s', async (_name, make) => {
      for (const pin of [true, false]) {
        for (const parts of [
          [],
          ['metadata'],
          ['list'],
          ['metadata', 'list'],
        ]) {
          const answers: unknown[] = [];
          for (const on of [false, true]) {
            mockPlatform.__reset();
            SessionKeyVault.clear();
            const a = await make();
            if (pin) await withPin();
            else mockPlatform.__kv.set(LIST, JSON.stringify(OTHERS));
            await storeRecord(a, parts as ('metadata' | 'list')[]);
            const before = snapshot();
            const result = await repair(a, { recreate: on });
            answers.push([
              result,
              changedKeys(before).map((k) => k.replace(a.id, 'ID')),
            ]);
          }
          expect(answers[1]).toEqual(answers[0]);
          // Nothing but the key is ever written for these records.
          expect(answers[0]).toEqual([
            expect.anything(),
            (answers[0] as [{ kind: string }])[0].kind === 'repaired'
              ? ['secure:voi_account_secret_ID']
              : [],
          ]);
        }
      }
    });
  });
});
