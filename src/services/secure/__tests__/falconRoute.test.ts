// The falcon signing route: which accounts sign with a post-quantum record in
// this wallet, what reads unavailable, and the order of the lookups (a Falcon
// signer is found before the Ledger and own-key lookups, so its entropy never
// reaches ed25519 code). No key is read anywhere in this file.

const mockGetCurrentWallet = jest.fn();
const mockStorageGetPrivateKey = jest.fn();
const mockProbeSecretPresence = jest.fn(async (..._args: unknown[]) => false);
const mockGetAccountRekeyInfo = jest.fn();
const mockFalconReady = jest.fn(async () => true);

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockStorageGetPrivateKey(...args),
    probeSecretPresenceStrict: (...args: unknown[]) =>
      mockProbeSecretPresence(...args),
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: (...args: unknown[]) =>
        mockGetAccountRekeyInfo(...args),
    }),
  },
}));
jest.mock('@/store/walletStore', () => ({
  getRekeyStateStrict: async (address: string) => {
    const { deriveRekeyState } = require('@/services/wallet/rekeyState');
    const info = await mockGetAccountRekeyInfo(address, true);
    const wallet = await mockGetCurrentWallet();
    return deriveRekeyState(address, info, wallet?.accounts ?? []);
  },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: () => mockFalconReady(),
}));
jest.mock('@/services/wallet/ownKeyCustody', () => {
  const actual = jest.requireActual('@/services/wallet/ownKeyCustody');
  return { ...actual, findOwnKeySigner: jest.fn(actual.findOwnKeySigner) };
});
jest.mock('@/services/ledger/simpleLedgerSigner', () => ({
  simpleLedgerSigner: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));

import algosdk from 'algosdk';
import { SecureKeyManager } from '../keyManager';
import {
  POST_QUANTUM_REKEYED_ON_CHAIN_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
} from '../falcon/postQuantum';
import {
  filterAirgapSignableAccounts,
  findFalconSigner,
  findOwnKeySigner,
  isOwnKeyType,
} from '@/services/wallet/ownKeyCustody';
import { deriveRekeyState } from '@/services/wallet/rekeyState';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';

const address = (seed: number) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(seed));

const F = address(7);
const F2 = address(6);
const X = address(5);
const S = address(8);
const W = address(9);
const L = address(10);
const PLAIN = address(11);

const base = { publicKey: '', isHidden: false, createdAt: '', lastUsed: '' };

const falcon = {
  ...base,
  id: 'pq-1',
  address: F,
  type: AccountType.FALCON,
  scheme: 'f1',
  salt: 0,
  backupVerified: false,
} as unknown as AccountMetadata;
const falconRekeyed = {
  ...falcon,
  id: 'pq-2',
  address: F2,
} as unknown as AccountMetadata;
const standard = {
  ...base,
  id: 'std-1',
  address: S,
  type: AccountType.STANDARD,
  mnemonic: '',
} as unknown as AccountMetadata;
const watch = {
  ...base,
  id: 'watch-1',
  address: W,
  type: AccountType.WATCH,
} as unknown as AccountMetadata;
const ledger = {
  ...base,
  id: 'ledger-1',
  address: L,
  type: AccountType.LEDGER,
  deviceId: 'dev',
  derivationIndex: 0,
  derivationPath: "m/44'/283'/0'/0/0",
} as unknown as AccountMetadata;
const plain = {
  ...standard,
  id: 'std-2',
  address: PLAIN,
} as unknown as AccountMetadata;

const accounts = [falcon, falconRekeyed, standard, watch, ledger, plain];

beforeEach(() => {
  mockGetCurrentWallet.mockReset();
  mockGetCurrentWallet.mockResolvedValue({ accounts });
  mockStorageGetPrivateKey.mockReset();
  mockProbeSecretPresence.mockClear();
  mockFalconReady.mockReset();
  mockFalconReady.mockResolvedValue(true);
  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockImplementation(async (addr: string) => {
    if (addr === S || addr === W || addr === L) {
      return { isRekeyed: true, authAddress: F };
    }
    if (addr === F2) return { isRekeyed: true, authAddress: X };
    return { isRekeyed: false };
  });
  jest.mocked(findOwnKeySigner).mockClear();
});

afterEach(() => {
  expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
});

describe('resolveSigningRoute: the falcon route', () => {
  it('a post-quantum record that is not rekeyed signs as itself', async () => {
    await expect(SecureKeyManager.resolveSigningRoute(F)).resolves.toEqual({
      kind: 'falcon',
      signingAccountId: 'pq-1',
      signingAddress: F,
    });
  });

  it.each([
    ['a standard account', S],
    ['a watch account', W],
    ['a Ledger account', L],
  ])(
    '%s rekeyed to a post-quantum record signs with that record',
    async (_label, addr) => {
      await expect(
        SecureKeyManager.resolveSigningRoute(addr, NetworkId.VOI_MAINNET)
      ).resolves.toEqual({
        kind: 'falcon',
        signingAccountId: 'pq-1',
        signingAddress: F,
        rekeyedTo: F,
      });
    }
  );

  it('a post-quantum record rekeyed on chain reads unavailable, post-quantum', async () => {
    const route = await SecureKeyManager.resolveSigningRoute(F2);
    expect(route).toEqual({
      kind: 'unavailable',
      reason: POST_QUANTUM_REKEYED_ON_CHAIN_COPY,
      postQuantum: true,
      rekeyedTo: X,
    });
    expect(POST_QUANTUM_REKEYED_ON_CHAIN_COPY).toMatch(/rekeyed/);
    expect(mockFalconReady).not.toHaveBeenCalled();
  });

  it.each([
    ['the post-quantum record', F, undefined],
    ['an account rekeyed to it', S, F],
  ])(
    'Falcon not ready: %s reads unavailable with the unavailable copy',
    async (_label, addr, rekeyedTo) => {
      mockFalconReady.mockResolvedValue(false);
      const route = await SecureKeyManager.resolveSigningRoute(addr);
      expect(route).toEqual({
        kind: 'unavailable',
        reason: POST_QUANTUM_UNAVAILABLE_COPY,
        postQuantum: true,
        ...(rekeyedTo ? { rekeyedTo } : {}),
      });
    }
  );

  it('a post-quantum auth address never reaches the own-key lookup', async () => {
    await SecureKeyManager.resolveSigningRoute(S);
    expect(findOwnKeySigner).not.toHaveBeenCalled();
    expect(mockProbeSecretPresence).not.toHaveBeenCalled();
  });

  it('an ed25519 account is unchanged and never waits on Falcon readiness', async () => {
    await expect(SecureKeyManager.resolveSigningRoute(PLAIN)).resolves.toEqual({
      kind: 'software',
      signingAddress: PLAIN,
      rekeyedTo: undefined,
    });
    expect(mockFalconReady).not.toHaveBeenCalled();
  });
});

describe('getSigningInfo', () => {
  it('a post-quantum record signs as itself, scheme falcon', async () => {
    await expect(
      SecureKeyManager.getSigningInfo(F, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({
      canSign: true,
      scheme: 'falcon',
      signingAddress: F,
      signingAccountId: 'pq-1',
      isRekeyed: false,
    });
  });

  it('an account rekeyed to one names the post-quantum signer', async () => {
    await expect(
      SecureKeyManager.getSigningInfo(S, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({
      canSign: true,
      scheme: 'falcon',
      signingAddress: F,
      signingAccountId: 'pq-1',
      isRekeyed: true,
      authAddress: F,
    });
  });

  it('canSign follows the route: false when Falcon is not ready', async () => {
    mockFalconReady.mockResolvedValue(false);
    await expect(
      SecureKeyManager.getSigningInfo(S, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({ canSign: false, scheme: 'falcon' });
    await expect(
      SecureKeyManager.getSigningInfo(F, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({ canSign: false, scheme: 'falcon' });
  });

  it('a post-quantum record rekeyed on chain cannot sign', async () => {
    await expect(
      SecureKeyManager.getSigningInfo(F2, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({ canSign: false, scheme: 'falcon' });
  });

  it('an ed25519 account reports scheme ed25519', async () => {
    await expect(
      SecureKeyManager.getSigningInfo(PLAIN, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({
      canSign: true,
      scheme: 'ed25519',
      signingAccountId: 'std-2',
    });
  });
});

describe('custody helpers and rekey state', () => {
  it('findFalconSigner finds a post-quantum record by address, case-insensitively', () => {
    expect(findFalconSigner(F, accounts)).toBe(falcon);
    expect(findFalconSigner(F.toLowerCase(), accounts)).toBe(falcon);
    expect(findFalconSigner(S, accounts)).toBeUndefined();
    expect(findFalconSigner(X, accounts)).toBeUndefined();
  });

  it('isOwnKeyType stays ed25519-only and the airgap list excludes a post-quantum record', async () => {
    expect(isOwnKeyType(falcon)).toBe(false);
    await expect(filterAirgapSignableAccounts([falcon])).resolves.toEqual([]);
  });

  it('deriveRekeyState: an account rekeyed to a post-quantum record can sign', () => {
    expect(
      deriveRekeyState(S, { isRekeyed: true, authAddress: F }, accounts)
    ).toEqual({
      status: 'loaded',
      isRekeyed: true,
      authAddress: F,
      canSign: true,
    });
    expect(
      deriveRekeyState(S, { isRekeyed: true, authAddress: X }, accounts)
    ).toMatchObject({ canSign: false });
  });
});
