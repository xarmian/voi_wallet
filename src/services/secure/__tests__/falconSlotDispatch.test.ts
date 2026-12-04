// A secret slot is checked by the RECORD'S type, never by the stored key's
// length. A standard slot expects a 64-byte ed25519 key; a post-quantum slot
// expects the 32 bytes of Falcon entropy. Any other length for the record's
// type reads occupied-unreadable, and a restore repair never writes over it.
// Real AccountSecureStorage; only platform storage is mocked.
//
// SECURITY NOTE: throwaway keys only; nothing is logged.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  return {
    __secure: secure,
    __kv: kv,
    __reset: () => {
      secure.clear();
      kv.clear();
    },
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: async (k: string) => (secure.has(k) ? secure.get(k)! : null),
      setItem: async (k: string, v: string) => {
        secure.set(k, v);
      },
      deleteItem: async (k: string) => {
        secure.delete(k);
      },
      getItemWithAuth: async (k: string) =>
        secure.has(k) ? secure.get(k)! : null,
    },
    storage: {
      getItem: async (k: string) => (kv.has(k) ? kv.get(k)! : null),
      setItem: async (k: string, v: string) => {
        kv.set(k, v);
      },
      removeItem: async (k: string) => {
        kv.delete(k);
      },
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'falcon-slot-device' },
  };
});

import algosdk from 'algosdk';
import * as platform from '@/platform';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';
import { deriveFalcon, falconSelfTestHooks } from '../falcon/falconKeys';
import { runFalconSelfTest } from '../falcon/selfTest';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';

const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __reset: () => void;
};

const SECRET = (id: string) => `voi_account_secret_${id}`;

const internals = AccountSecureStorage as unknown as {
  decryptPrivateKey(encrypted: string): Promise<Uint8Array>;
  scheduleV2UpgradeAfterStore(ids: string[]): void;
  scanQuarantinedKeyLocked(
    id: string
  ): Promise<{ unreadable: true } | { address: string }>;
};

let seq = 0;
const nextId = () => `acct-${++seq}`;
const now = () => new Date().toISOString();
const gen = () => AccountSecureStorage.getResetGeneration();

function falconAccount(id = nextId()) {
  const entropy = algosdk.generateAccount().sk.slice(0, 32);
  const d = deriveFalcon(entropy);
  const meta = {
    id,
    address: d.address,
    publicKey: Buffer.from(algosdk.decodeAddress(d.address).publicKey).toString(
      'hex'
    ),
    type: AccountType.FALCON,
    scheme: 'f1',
    salt: d.salt,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: now(),
    lastUsed: now(),
    backupVerified: false,
  } as unknown as AccountMetadata;
  return { id, address: d.address, entropy, meta };
}

function standardAccount(id = nextId(), address?: string) {
  const kp = algosdk.generateAccount();
  const addr = address ?? kp.addr.toString();
  const meta = {
    id,
    address: addr,
    publicKey: Buffer.from(algosdk.decodeAddress(addr).publicKey).toString(
      'hex'
    ),
    type: AccountType.STANDARD,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: now(),
    lastUsed: now(),
    mnemonic: '',
    hasBackup: false,
    backupVerified: false,
  } as unknown as AccountMetadata;
  return { id, address: addr, sk: kp.sk, meta };
}

async function seed(meta: AccountMetadata, key: Uint8Array) {
  const token = await AccountSecureStorage.storeAccountForCreation(
    meta,
    Uint8Array.from(key),
    gen()
  );
  await AccountSecureStorage.commitPendingCreate(meta.id, token, {
    upgrade: false,
  });
}

async function storedKey(id: string): Promise<Uint8Array> {
  const payload = JSON.parse(mockPlatform.__secure.get(SECRET(id))!) as {
    encryptedPrivateKey: string;
  };
  return internals.decryptPrivateKey(payload.encryptedPrivateKey);
}

const listed = async () => true;

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  mockPlatform.__reset();
  SessionKeyVault.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .spyOn(internals, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  falconSelfTestHooks.record(true);
});

describe('inspectSecretSlot for a post-quantum record', () => {
  it('reads key-matches for the entropy of its own address', async () => {
    const a = falconAccount();
    await seed(a.meta, a.entropy);
    await expect(
      AccountSecureStorage.inspectSecretSlot(a.id, a.address, 'falcon')
    ).resolves.toEqual({ state: 'key-matches', vault: 'locked' });
  });

  it("reads key-other for another account's entropy", async () => {
    const a = falconAccount();
    const b = falconAccount();
    await seed(a.meta, a.entropy);
    await expect(
      AccountSecureStorage.inspectSecretSlot(a.id, b.address, 'falcon')
    ).resolves.toEqual({ state: 'key-other', vault: 'locked' });
  });

  it('reads occupied-unreadable, never empty, while Falcon is unavailable', async () => {
    const a = falconAccount();
    await seed(a.meta, a.entropy);
    falconSelfTestHooks.record(false);
    await expect(
      AccountSecureStorage.inspectSecretSlot(a.id, a.address, 'falcon')
    ).resolves.toEqual({ state: 'occupied-unreadable', vault: 'locked' });
  });

  it('reads an untouched slot as empty', async () => {
    const a = falconAccount();
    await expect(
      AccountSecureStorage.inspectSecretSlot(a.id, a.address, 'falcon')
    ).resolves.toEqual({ state: 'empty', vault: 'locked' });
  });
});

describe('a key of the wrong length for the record type', () => {
  it('32 bytes in a standard slot read occupied-unreadable, and repair leaves them', async () => {
    const s = standardAccount();
    // A standard record whose slot holds only the first 32 bytes of its key.
    await seed(s.meta, s.sk.slice(0, 32));
    const before = mockPlatform.__secure.get(SECRET(s.id));

    await expect(
      AccountSecureStorage.inspectSecretSlot(s.id, s.address, 'ed25519')
    ).resolves.toEqual({ state: 'occupied-unreadable', vault: 'locked' });

    const result = await AccountSecureStorage.repairMissingKeyForRestore(
      s.meta,
      Uint8Array.from(s.sk),
      gen(),
      listed
    );
    expect(result).toEqual({ kind: 'not-empty', state: 'occupied-unreadable' });
    expect(mockPlatform.__secure.get(SECRET(s.id))).toBe(before);
  });

  it('64 bytes in a post-quantum slot read occupied-unreadable, and repair leaves them', async () => {
    const f = falconAccount();
    // The slot under the post-quantum record's id holds a full ed25519 key.
    const s = standardAccount(f.id, f.address);
    await seed(s.meta, s.sk);
    const before = mockPlatform.__secure.get(SECRET(f.id));

    await expect(
      AccountSecureStorage.inspectSecretSlot(f.id, f.address, 'falcon')
    ).resolves.toEqual({ state: 'occupied-unreadable', vault: 'locked' });

    const result = await AccountSecureStorage.repairMissingKeyForRestore(
      f.meta,
      Uint8Array.from(f.entropy),
      gen(),
      listed
    );
    expect(result).toEqual({ kind: 'not-empty', state: 'occupied-unreadable' });
    expect(mockPlatform.__secure.get(SECRET(f.id))).toBe(before);
  });
});

describe('repairMissingKeyForRestore for a post-quantum record', () => {
  it('writes the 32 bytes into its empty slot', async () => {
    const f = falconAccount();
    await seed(f.meta, f.entropy);
    mockPlatform.__secure.delete(SECRET(f.id));

    const result = await AccountSecureStorage.repairMissingKeyForRestore(
      f.meta,
      Uint8Array.from(f.entropy),
      gen(),
      listed
    );
    expect(result).toEqual({ kind: 'repaired' });
    const key = await storedKey(f.id);
    expect(Buffer.from(key).toString('hex')).toBe(
      Buffer.from(f.entropy).toString('hex')
    );
  });

  it('refuses entropy that derives another address and writes nothing', async () => {
    const f = falconAccount();
    const other = falconAccount();
    await seed(f.meta, f.entropy);
    mockPlatform.__secure.delete(SECRET(f.id));

    const result = await AccountSecureStorage.repairMissingKeyForRestore(
      f.meta,
      Uint8Array.from(other.entropy),
      gen(),
      listed
    );
    expect(result).toEqual({ kind: 'skipped' });
    expect(mockPlatform.__secure.has(SECRET(f.id))).toBe(false);
  });

  it('refuses while Falcon is unavailable and writes nothing', async () => {
    const f = falconAccount();
    await seed(f.meta, f.entropy);
    mockPlatform.__secure.delete(SECRET(f.id));
    falconSelfTestHooks.record(false);

    const result = await AccountSecureStorage.repairMissingKeyForRestore(
      f.meta,
      Uint8Array.from(f.entropy),
      gen(),
      listed
    );
    expect(result).toEqual({ kind: 'skipped' });
    expect(mockPlatform.__secure.has(SECRET(f.id))).toBe(false);
  });
});

describe('the post-quantum record in storage', () => {
  it('a 32-byte quarantined key scans as unreadable', async () => {
    const f = falconAccount();
    await seed(f.meta, f.entropy);
    await expect(internals.scanQuarantinedKeyLocked(f.id)).resolves.toEqual({
      unreadable: true,
    });
  });

  it('retrieveAccount returns a post-quantum record', async () => {
    const f = falconAccount();
    await seed(f.meta, f.entropy);
    await expect(AccountSecureStorage.retrieveAccount(f.id)).resolves.toEqual(
      expect.objectContaining({
        id: f.id,
        address: f.address,
        type: AccountType.FALCON,
        scheme: 'f1',
        backupVerified: false,
      })
    );
  });

  it('the store refuses a post-quantum key that is not 32 bytes', async () => {
    const f = falconAccount();
    await expect(
      AccountSecureStorage.storeAccountForCreation(
        f.meta,
        algosdk.generateAccount().sk,
        gen()
      )
    ).rejects.toThrow();
    expect(mockPlatform.__secure.has(SECRET(f.id))).toBe(false);
  });
});
