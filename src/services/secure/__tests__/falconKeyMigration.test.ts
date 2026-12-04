// The 32 bytes in a post-quantum slot survive every re-wrap unchanged: the
// first PIN (device key to v2), a PIN change, and the single-account v2
// migration. The re-wrap paths never assume a key length.
//
// SECURITY NOTE: the "entropy" is throwaway random bytes and the PINs are
// throwaway strings; nothing is logged.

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
      setItemWithAuth: async (k: string, v: string) => {
        secure.set(k, v);
      },
    },
    storage: {
      getItem: async (k: string) => (kv.has(k) ? kv.get(k)! : null),
      setItem: async (k: string, v: string) => {
        kv.set(k, v);
      },
      removeItem: async (k: string) => {
        kv.delete(k);
      },
      multiRemove: async (keys: string[]) => {
        keys.forEach((k) => kv.delete(k));
      },
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'falcon-migration-device' },
  };
});

import { randomBytes } from 'crypto';
import algosdk from 'algosdk';
import * as platform from '@/platform';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';
import {
  decryptKeyEnvelopeV2,
  encryptKeyEnvelopeV2,
  KeyEnvelopeV2,
} from '../envelopeV2';
import type { ScryptKdfParams } from '../../backup/types';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';

const DEVICE_ID = 'falcon-migration-device';
const PIN_ITERATIONS = 8000;
const FAST_PARAMS: ScryptKdfParams = { N: 2 ** 12, r: 8, p: 1, dkLen: 32 };
const PIN = '135790';
const NEW_PIN = '246801';

const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __reset: () => void;
};

const asPriv = AccountSecureStorage as unknown as {
  encryptPrivateKeyV2: (
    keyBytes: Uint8Array,
    secret: string,
    secretSource: 'pin' | 'passphrase',
    options: { deviceBound: boolean }
  ) => Promise<KeyEnvelopeV2>;
  persistPinCredential: (data: {
    hash: string;
    iterations: number;
    salt: string;
    secretSource: 'pin' | 'passphrase';
  }) => Promise<void>;
  hashPin: (pin: string, salt: string, iterations: number) => string;
  scheduleV2UpgradeAfterStore(ids: string[]): void;
  throttleMirror: unknown;
  legacyCheckRequired: boolean | undefined;
};

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

function useFastWriter(): void {
  jest
    .spyOn(asPriv, 'encryptPrivateKeyV2')
    .mockImplementation(async (keyBytes, secret, secretSource, options) =>
      encryptKeyEnvelopeV2({
        plaintext: keyBytes,
        secret,
        secretSource,
        deviceSecret: options.deviceBound ? DEVICE_ID : undefined,
        kdfParams: FAST_PARAMS,
      })
    );
}

async function seedCredential(pin: string): Promise<void> {
  const salt = 'a'.repeat(64);
  await asPriv.persistPinCredential({
    hash: await asPriv.hashPin(pin, salt, PIN_ITERATIONS),
    iterations: PIN_ITERATIONS,
    salt,
    secretSource: 'pin',
  });
}

/** A post-quantum record whose slot holds 32 bytes, as a create writes it. */
async function seedFalcon(id: string): Promise<Uint8Array> {
  const entropy = Uint8Array.from(randomBytes(32));
  const address = algosdk.encodeAddress(Uint8Array.from(randomBytes(32)));
  const meta = {
    id,
    address,
    publicKey: hex(algosdk.decodeAddress(address).publicKey),
    type: AccountType.FALCON,
    scheme: 'f1',
    salt: 0,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
    lastUsed: new Date().toISOString(),
    backupVerified: false,
  } as unknown as AccountMetadata;
  const token = await AccountSecureStorage.storeAccountForCreation(
    meta,
    Uint8Array.from(entropy),
    AccountSecureStorage.getResetGeneration()
  );
  await AccountSecureStorage.commitPendingCreate(id, token, { upgrade: false });
  return entropy;
}

function blobs(id: string): KeyEnvelopeV2[] {
  const payload = JSON.parse(
    mockPlatform.__secure.get(`voi_account_secret_${id}`)!
  ) as { blobs?: KeyEnvelopeV2[] };
  return payload.blobs ?? [];
}

async function readUnder(id: string, secret: string): Promise<Uint8Array> {
  const [blob] = blobs(id);
  const key = await decryptKeyEnvelopeV2(blob, secret, DEVICE_ID);
  if (!key) throw new Error('blob did not open');
  return key;
}

beforeEach(() => {
  mockPlatform.__reset();
  AccountSecureStorage.clearPrivateKeyCache();
  SessionKeyVault.clear();
  asPriv.throttleMirror = null;
  asPriv.legacyCheckRequired = undefined;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .spyOn(asPriv, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
});

afterEach(() => {
  SessionKeyVault.clear();
  jest.restoreAllMocks();
});

describe('re-wrapping a post-quantum key', () => {
  it('setupPin keeps the 32 bytes unchanged', async () => {
    useFastWriter();
    const entropy = await seedFalcon('pq-setup');
    await AccountSecureStorage.setupPin(PIN, 'pin');
    const key = await readUnder('pq-setup', PIN);
    expect(key).toHaveLength(32);
    expect(hex(key)).toBe(hex(entropy));
  }, 20000);

  it('changePin keeps the 32 bytes unchanged', async () => {
    useFastWriter();
    const entropy = await seedFalcon('pq-change');
    await AccountSecureStorage.setupPin(PIN, 'pin');
    await AccountSecureStorage.changePin(PIN, NEW_PIN);
    const key = await readUnder('pq-change', NEW_PIN);
    expect(key).toHaveLength(32);
    expect(hex(key)).toBe(hex(entropy));
    await expect(
      decryptKeyEnvelopeV2(blobs('pq-change')[0], PIN, DEVICE_ID)
    ).resolves.toBeNull();
  }, 20000);

  it('the v2 migration keeps the 32 bytes unchanged', async () => {
    useFastWriter();
    const entropy = await seedFalcon('pq-migrate');
    await seedCredential(PIN);
    await expect(
      AccountSecureStorage.migrateAccountToV2('pq-migrate', PIN, 'pin')
    ).resolves.toBe('MIGRATED');
    const key = await readUnder('pq-migrate', PIN);
    expect(key).toHaveLength(32);
    expect(hex(key)).toBe(hex(entropy));
  }, 20000);
});
