/**
 * The per-key lock between deleting a post-quantum record and an upgrade that
 * rekeys to it:
 * - one holder at a time per key; release is idempotent and a stale release
 *   never frees a later holder's lock;
 * - the service delete of a FALCON record takes it first and refuses while
 *   an upgrade holds it;
 * - under it, the delete re-reads the record and refuses one with a pending
 *   upgrade marker, then runs the deletion guard for every caller;
 * - the delete releases it on success and on every failure.
 *
 * SECURITY NOTE: no secret material; addresses are generated in-process.
 */
let mockStore: Record<string, string> = {};

jest.mock('@/platform', () => ({
  storage: {
    getItem: jest.fn(async (k: string) =>
      Object.prototype.hasOwnProperty.call(mockStore, k) ? mockStore[k] : null
    ),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStore[k] = v;
    }),
    removeItem: jest.fn(async (k: string) => {
      delete mockStore[k];
    }),
  },
  secureStorage: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    deleteItem: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
const mockGetAccountRekeyInfo = jest.fn();
const mockDiscoverAuthAccounts = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: (...args: unknown[]) =>
        mockGetAccountRekeyInfo(...args),
    }),
  },
}));
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {
    discoverAuthAccounts: (...args: unknown[]) =>
      mockDiscoverAuthAccounts(...args),
  },
}));

const mockSecureDeleteAccount = jest.fn(async (_id: string) => {});
jest.mock('../../secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    deleteAccount: (id: string) => mockSecureDeleteAccount(id),
  },
}));

import algosdk from 'algosdk';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { MultiAccountWalletService as Service } from '../index';
import {
  falconDeletionRefusal,
  FALCON_DELETION_UNCHECKED_COPY,
} from '../falconDeletionGuard';
import {
  FALCON_SIGNER_BUSY_COPY,
  FALCON_SIGNER_UPGRADE_PENDING_COPY,
  tryLockFalconKey,
} from '../falconKeyLock';

const WALLET_KEY = 'voi_wallet_metadata';
let F = '';
let A = '';

const seed = (type: AccountType = AccountType.FALCON) => {
  F = algosdk.generateAccount().addr.toString();
  A = algosdk.generateAccount().addr.toString();
  mockStore[WALLET_KEY] = JSON.stringify({
    id: 'wallet-1',
    version: '1.0',
    createdAt: '2026-01-01T00:00:00.000Z',
    activeAccountId: 'src',
    accounts: [
      {
        id: 'src',
        address: A,
        type: AccountType.STANDARD,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'pq',
        address: F,
        type,
        scheme: 'f1',
        salt: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
};
const storedIds = (): string[] =>
  JSON.parse(mockStore[WALLET_KEY]).accounts.map((a: { id: string }) => a.id);
const deletePq = (type: AccountType = AccountType.FALCON) =>
  Service.deleteAccount('pq', { address: F, type, keyless: false });
/** Free now: taking it succeeds (and is released again). */
const expectFree = (id = 'pq') => {
  const release = tryLockFalconKey(id);
  expect(release).not.toBeNull();
  release?.();
};

beforeEach(() => {
  mockStore = {};
  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });
  mockDiscoverAuthAccounts.mockReset();
  mockDiscoverAuthAccounts.mockResolvedValue({ authAccounts: [], errors: [] });
  mockSecureDeleteAccount.mockReset();
  mockSecureDeleteAccount.mockImplementation(async () => {});
  seed();
});

describe('the lock', () => {
  it('has one holder at a time per key', () => {
    const release = tryLockFalconKey('k1');
    expect(release).not.toBeNull();
    expect(tryLockFalconKey('k1')).toBeNull();
    // Another key is independent.
    const other = tryLockFalconKey('k2');
    expect(other).not.toBeNull();
    other!();
    release!();
    expectFree('k1');
  });

  it('release is idempotent, and a stale release never frees a later holder', () => {
    const first = tryLockFalconKey('k1')!;
    first();
    first();
    const second = tryLockFalconKey('k1');
    expect(second).not.toBeNull();
    first();
    expect(tryLockFalconKey('k1')).toBeNull();
    second!();
    expectFree('k1');
  });
});

describe('deleting a post-quantum record', () => {
  it('refuses while an upgrade holds the key, deleting nothing', async () => {
    const release = tryLockFalconKey('pq')!;
    try {
      await expect(deletePq()).rejects.toThrow(FALCON_SIGNER_BUSY_COPY);
    } finally {
      release();
    }
    expect(mockSecureDeleteAccount).not.toHaveBeenCalled();
    expect(storedIds()).toEqual(['src', 'pq']);
  });

  it('refuses a marker written after an earlier guard check passed, deleting nothing', async () => {
    // A guard check (the Settings pre-check, say) runs first and finds nothing.
    await expect(
      falconDeletionRefusal({ id: 'pq', address: F, type: AccountType.FALCON })
    ).resolves.toBeNull();
    // An upgrade then writes its marker before the delete runs.
    await Service.addPendingUpgrade('pq', {
      sourceAddress: A,
      networkId: NetworkId.VOI_MAINNET,
      txId: 'T1',
      lastValid: '1100',
    });

    await expect(deletePq()).rejects.toThrow(
      FALCON_SIGNER_UPGRADE_PENDING_COPY
    );
    expect(mockSecureDeleteAccount).not.toHaveBeenCalled();
    expect(storedIds()).toEqual(['src', 'pq']);
    expectFree();
  });

  it('holds the key while it deletes the secret and the record, then releases it', async () => {
    let lockedDuringDelete: boolean | undefined;
    mockSecureDeleteAccount.mockImplementation(async () => {
      const probe = tryLockFalconKey('pq');
      lockedDuringDelete = probe === null;
      probe?.();
    });

    await deletePq();

    expect(lockedDuringDelete).toBe(true);
    expect(mockSecureDeleteAccount).toHaveBeenCalledWith('pq');
    expect(storedIds()).toEqual(['src']);
    expectFree();
  });

  it('releases the key when the secret delete fails', async () => {
    mockSecureDeleteAccount.mockRejectedValue(new Error('keystore'));
    await expect(deletePq()).rejects.toThrow('keystore');
    expect(storedIds()).toEqual(['src', 'pq']);
    expectFree();
  });

  it('releases the key when the precondition refuses', async () => {
    await expect(
      Service.deleteAccount('pq', {
        address: A,
        type: AccountType.FALCON,
        keyless: false,
      })
    ).rejects.toThrow();
    expect(mockSecureDeleteAccount).not.toHaveBeenCalled();
    expectFree();
  });

  it('a second delete proceeds once a refused one has released the key', async () => {
    const release = tryLockFalconKey('pq')!;
    try {
      await expect(deletePq()).rejects.toThrow(FALCON_SIGNER_BUSY_COPY);
    } finally {
      release();
    }
    await deletePq();
    expect(storedIds()).toEqual(['src']);
  });
});

describe('the service deletion guard under the lock', () => {
  it('refuses a direct delete when another wallet account is rekeyed to the key', async () => {
    mockGetAccountRekeyInfo.mockImplementation(async (address: string) => ({
      isRekeyed: address === A,
      authAddress: address === A ? F : undefined,
    }));
    const name = `${A.slice(0, 6)}...${A.slice(-4)}`;

    await expect(deletePq()).rejects.toThrow(
      `This post-quantum key signs for ${name} on Voi Network and Algorand. Deleting it would leave that account with no key on this device. Remove the rekey first, or keep this key.`
    );
    expect(mockSecureDeleteAccount).not.toHaveBeenCalled();
    expect(storedIds()).toEqual(['src', 'pq']);
    expectFree();
  });

  it('runs both chain lookups while the key is held', async () => {
    const heldDuringCheck: boolean[] = [];
    const probeHeld = () => {
      const probe = tryLockFalconKey('pq');
      heldDuringCheck.push(probe === null);
      probe?.();
    };
    mockGetAccountRekeyInfo.mockImplementation(async () => {
      probeHeld();
      return { isRekeyed: false };
    });
    mockDiscoverAuthAccounts.mockImplementation(async () => {
      probeHeld();
      return { authAccounts: [], errors: [] };
    });

    await deletePq();

    // Two rekey lookups (one per network for the other account), then the
    // discovery lookup.
    expect(heldDuringCheck).toEqual([true, true, true]);
    expectFree();
  });

  it.each(['unavailable', 'discovery errors', 'lookup throws'])(
    'refuses when the lookup fails: %s',
    async (failure) => {
      if (failure === 'unavailable') {
        mockGetAccountRekeyInfo.mockResolvedValue({ unavailable: true });
      } else if (failure === 'discovery errors') {
        mockDiscoverAuthAccounts.mockResolvedValue({
          authAccounts: [],
          errors: ['lookup failed'],
        });
      } else {
        mockGetAccountRekeyInfo.mockRejectedValue(new Error('lookup failed'));
      }

      await expect(deletePq()).rejects.toThrow(FALCON_DELETION_UNCHECKED_COPY);
      expect(mockSecureDeleteAccount).not.toHaveBeenCalled();
      expect(storedIds()).toEqual(['src', 'pq']);
      expectFree();
    }
  );

  it('deletes when the chain is clean and discovery is empty', async () => {
    await deletePq();
    expect(mockGetAccountRekeyInfo).toHaveBeenCalledWith(A, true, true);
    expect(mockDiscoverAuthAccounts).toHaveBeenCalledWith({
      ledgerAddresses: [F],
      networks: [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET],
      includeExisting: true,
      strict: true,
    });
    expect(mockSecureDeleteAccount).toHaveBeenCalledWith('pq');
    expect(storedIds()).toEqual(['src']);
    expectFree();
  });

  it('does not run the guard for a WATCH delete', async () => {
    seed(AccountType.WATCH);
    await deletePq(AccountType.WATCH);
    expect(mockGetAccountRekeyInfo).not.toHaveBeenCalled();
    expect(mockDiscoverAuthAccounts).not.toHaveBeenCalled();
    expect(mockSecureDeleteAccount).toHaveBeenCalledWith('pq');
    expect(storedIds()).toEqual(['src']);
  });
});

it('a delete of any other kind of account takes no post-quantum lock', async () => {
  seed(AccountType.STANDARD);
  const release = tryLockFalconKey('pq')!;
  try {
    await deletePq(AccountType.STANDARD);
  } finally {
    release();
  }
  expect(storedIds()).toEqual(['src']);
});
