// An account creation that starts while a wipe is running must leave nothing
// behind: no secret, no journal entry and no wallet metadata blob, even though
// clearAll and clearAllWallets have already run by the time it writes.
//
// SECURITY NOTE: key material is throwaway random bytes from algosdk; nothing
// real is used or logged. secureStorage / AsyncStorage are in-memory Map sinks.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();
// When set, the next AsyncStorage read reports it started, then waits for
// the release before it reads.
let mockHoldNextRead: { entered: () => void; release: Promise<void> } | null =
  null;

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
      getItem: jest.fn(async (k: string) => {
        const hold = mockHoldNextRead;
        if (hold) {
          mockHoldNextRead = null;
          hold.entered();
          await hold.release;
        }
        return mockKv.has(k) ? mockKv.get(k)! : null;
      }),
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
    deviceId: { getDeviceId: async () => 'creation-during-wipe-device' },
  };
});
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { AccountType, ResetRacedError, Wallet } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { MultiAccountWalletService as Service } from '../index';

const WALLET_KEY = 'voi_wallet_metadata';
const WALLET_TOMBSTONE_KEY = 'voi_wallet_wiped';
const JOURNAL_KEY = 'voi_pending_account_creates';
const SECRET_PREFIX = 'voi_account_secret_';

const secretKeys = () =>
  [...mockSecure.keys()].filter((k) => k.startsWith(SECRET_PREFIX));
const journal = (): Record<string, string> => {
  const raw = mockKv.get(JOURNAL_KEY);
  return raw ? (JSON.parse(raw) as Record<string, string>) : {};
};
const wallet = (): Wallet | null => {
  const raw = mockKv.get(WALLET_KEY);
  return raw ? (JSON.parse(raw) as Wallet) : null;
};

/** What the wipe does first: open its window and move the epoch. */
function startWipe() {
  openWipeWindow();
  runWipeResets();
}

/** The stores' part of the wipe, in the order runWipe calls them. */
async function clearStores() {
  await AccountSecureStorage.clearAll();
  await Service.clearAllWallets();
}

/**
 * Hold the next AsyncStorage read. `entered` resolves once that read has
 * started; the read finishes after `release()`.
 */
function holdNextRead() {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  mockHoldNextRead = {
    entered,
    release: new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  return { entered: started, release };
}

beforeEach(() => {
  mockHoldNextRead = null;
  mockSecure.clear();
  mockKv.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  closeWipeWindow();
  jest.restoreAllMocks();
});

describe('a creation that starts inside the wipe window', () => {
  it('createStandardAccount is refused and writes nothing', async () => {
    startWipe();
    await clearStores();
    await expect(
      Service.createStandardAccount({ type: AccountType.STANDARD })
    ).rejects.toBeInstanceOf(ResetRacedError);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(secretKeys()).toEqual([]);
    expect(journal()).toEqual({});
    expect(mockKv.get(WALLET_TOMBSTONE_KEY)).toBe('1');
  });

  it('addWatchAccount is refused and writes nothing', async () => {
    startWipe();
    await clearStores();
    await expect(
      Service.addWatchAccount({
        type: AccountType.WATCH,
        address: algosdk.generateAccount().addr.toString(),
      })
    ).rejects.toBeInstanceOf(ResetRacedError);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(mockKv.get(WALLET_TOMBSTONE_KEY)).toBe('1');
  });
});

describe('a creation that starts inside the wipe window and outlasts it', () => {
  // The window closes while the creation's first read is pending, so every
  // capture taken after that read would be an ordinary post-wipe value.
  async function startThenCloseWindow<T>(create: () => Promise<T>) {
    startWipe();
    await clearStores();
    const hold = holdNextRead();
    const created = create();
    await hold.entered;
    closeWipeWindow();
    hold.release();
    return created;
  }

  it('createStandardAccount is refused and writes nothing', async () => {
    await expect(
      startThenCloseWindow(() =>
        Service.createStandardAccount({ type: AccountType.STANDARD })
      )
    ).rejects.toBeInstanceOf(ResetRacedError);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(secretKeys()).toEqual([]);
    expect(journal()).toEqual({});
    expect(mockKv.get(WALLET_TOMBSTONE_KEY)).toBe('1');
  });

  it('addWatchAccount is refused and writes nothing', async () => {
    await expect(
      startThenCloseWindow(() =>
        Service.addWatchAccount({
          type: AccountType.WATCH,
          address: algosdk.generateAccount().addr.toString(),
        })
      )
    ).rejects.toBeInstanceOf(ResetRacedError);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(secretKeys()).toEqual([]);
    expect(journal()).toEqual({});
    expect(mockKv.get(WALLET_TOMBSTONE_KEY)).toBe('1');
  });

  function expectNothingWritten() {
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(secretKeys()).toEqual([]);
    expect(journal()).toEqual({});
    expect(mockKv.get(WALLET_TOMBSTONE_KEY)).toBe('1');
  }

  it('importStandardAccount is refused and writes nothing', async () => {
    const mnemonic = algosdk.secretKeyToMnemonic(algosdk.generateAccount().sk);
    await expect(
      startThenCloseWindow(() =>
        Service.importStandardAccount({ type: AccountType.STANDARD, mnemonic })
      )
    ).rejects.toBeInstanceOf(ResetRacedError);
    expectNothingWritten();
  });

  it('detectRekeyedAccount is refused and writes nothing', async () => {
    // The network check passes; the hold lands on the wallet read after it.
    jest
      .spyOn(
        Service as unknown as {
          verifyRekeyRelationship: () => Promise<boolean>;
        },
        'verifyRekeyRelationship'
      )
      .mockResolvedValue(true);
    await expect(
      startThenCloseWindow(() =>
        Service.detectRekeyedAccount({
          type: AccountType.REKEYED,
          originalAddress: algosdk.generateAccount().addr.toString(),
          authAddress: algosdk.generateAccount().addr.toString(),
        })
      )
    ).rejects.toBeInstanceOf(ResetRacedError);
    expectNothingWritten();
  });

  it('addRemoteSignerAccount is refused and writes nothing', async () => {
    const address = algosdk.generateAccount().addr.toString();
    await expect(
      startThenCloseWindow(() =>
        Service.addRemoteSignerAccount({
          type: AccountType.REMOTE_SIGNER,
          address,
          publicKey: Buffer.from(
            algosdk.decodeAddress(address).publicKey
          ).toString('hex'),
          signerDeviceId: 'signer-1',
        })
      )
    ).rejects.toBeInstanceOf(ResetRacedError);
    expectNothingWritten();
  });

  it('importAuthAccount is refused and writes nothing', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      startThenCloseWindow(() =>
        Service.importAuthAccount({
          authAccount: {
            address: algosdk.generateAccount().addr.toString(),
            authAddress: algosdk.generateAccount().addr.toString(),
            networkId: NetworkId.VOI_MAINNET,
            networkName: 'Voi',
            existsInWallet: false,
          },
        })
      )
    ).rejects.toBeInstanceOf(ResetRacedError);
    expectNothingWritten();
  });
});

describe('with no wipe window open', () => {
  it('a creation after the stores were cleared writes the wallet', async () => {
    await clearStores();
    const created = await Service.createStandardAccount({
      type: AccountType.STANDARD,
    });
    const watched = await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: algosdk.generateAccount().addr.toString(),
    });
    expect(wallet()?.accounts.map((a) => a.id)).toEqual([
      created.id,
      watched.id,
    ]);
    expect(secretKeys()).toEqual([`${SECRET_PREFIX}${created.id}`]);
    expect(journal()).toEqual({});
    expect(mockKv.has(WALLET_TOMBSTONE_KEY)).toBe(false);
  });
});
