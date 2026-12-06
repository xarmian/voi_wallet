// Post-quantum accounts can't sign or export a key yet. Every path that would
// read a key and hand it to ed25519 code refuses a post-quantum record (or an
// account rekeyed to one) BEFORE any key is read, with an explicit error.
//
// SECURITY NOTE: throwaway keys only. The secure store is mocked so each test
// can assert that no key was read.

const mockGetCurrentWallet = jest.fn();
const mockGetCurrentWalletConfirmed = jest.fn();
const mockStorageGetPrivateKey = jest.fn();
const mockProbeSecretPresence = jest.fn(async (..._args: unknown[]) => false);
const mockGetAccountRekeyInfo = jest.fn();

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
    getCurrentWalletConfirmed: () => mockGetCurrentWalletConfirmed(),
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
  whenFalconReady: async () => true,
}));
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
import { SimplifiedKeyManager } from '../simplifiedKeyManager';
import { registerFreshAuthPrompter, withFreshAuth } from '../freshAuth';
import {
  POST_QUANTUM_UNSUPPORTED_COPY,
  PostQuantumUnsupportedError,
} from '../falcon/postQuantum';
import { signPairingMessage } from '@/services/remoteSigner';
import {
  canTransferOwnKey,
  filterAirgapSignableAccounts,
  filterOwnKeyAccounts,
  findOwnKeySigner,
  holdsUsableOwnKey,
  probeOwnKey,
} from '@/services/wallet/ownKeyCustody';
import { RekeyManager } from '@/services/wallet/rekeyManager';
import {
  getSignableAccounts,
  resolveProposalEligibility,
} from '@/services/walletconnect/utils';
import { VOI_CHAIN_DATA } from '@/services/walletconnect/__tests__/chainFixtures';
import { AccountType } from '@/types/wallet';
import type { AccountMetadata } from '@/types/wallet';
import { NetworkId } from '@/types/network';

const address = (seed: number) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(seed));

const PQ = address(7);
const SOURCE = address(8);

const falcon = {
  id: 'pq-1',
  address: PQ,
  publicKey: '',
  type: AccountType.FALCON,
  scheme: 'f1',
  salt: 0,
  isHidden: false,
  createdAt: '',
  lastUsed: '',
  backupVerified: false,
} as unknown as AccountMetadata;

const rekeyedToFalcon = {
  id: 'std-1',
  address: SOURCE,
  publicKey: '',
  type: AccountType.STANDARD,
  mnemonic: '',
  isHidden: false,
  createdAt: '',
  lastUsed: '',
} as unknown as AccountMetadata;

const ledger = {
  id: 'ledger-1',
  address: address(9),
  publicKey: '',
  type: AccountType.LEDGER,
  deviceId: 'dev',
  derivationIndex: 0,
  derivationPath: "m/44'/283'/0'/0/0",
  isHidden: false,
  createdAt: '',
  lastUsed: '',
} as unknown as AccountMetadata;

const airgap = {
  id: 'rs-1',
  address: address(10),
  publicKey: '',
  type: AccountType.REMOTE_SIGNER,
  signerDeviceId: 'signer',
  pairedAt: '',
  isHidden: false,
  createdAt: '',
  lastUsed: '',
} as unknown as AccountMetadata;

const wallet = { accounts: [falcon, rekeyedToFalcon, ledger, airgap] };

function txn(sender: string) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 0,
    suggestedParams: {
      flatFee: true,
      fee: 1000,
      minFee: 1000,
      firstValid: 1,
      lastValid: 100,
      genesisID: 'voimain-v1.0',
      genesisHash: new Uint8Array(32),
    },
  });
}

beforeEach(() => {
  mockGetCurrentWallet.mockReset();
  mockGetCurrentWallet.mockResolvedValue(wallet);
  mockGetCurrentWalletConfirmed.mockReset();
  mockGetCurrentWalletConfirmed.mockImplementation(() =>
    mockGetCurrentWallet()
  );
  mockStorageGetPrivateKey.mockReset();
  mockStorageGetPrivateKey.mockResolvedValue(new Uint8Array(32).fill(1));
  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockImplementation(async (addr: string) =>
    addr === SOURCE
      ? { isRekeyed: true, authAddress: PQ }
      : { isRekeyed: false }
  );
});

describe('the signing route', () => {
  it("a post-quantum account's route is the falcon route, found before any key probe", async () => {
    await expect(SecureKeyManager.resolveSigningRoute(PQ)).resolves.toEqual({
      kind: 'falcon',
      signingAccountId: 'pq-1',
      signingAddress: PQ,
    });
    expect(mockProbeSecretPresence).not.toHaveBeenCalled();
  });

  it('an account rekeyed to a post-quantum record resolves to the falcon route', async () => {
    await expect(SecureKeyManager.resolveSigningRoute(SOURCE)).resolves.toEqual(
      {
        kind: 'falcon',
        signingAccountId: 'pq-1',
        signingAddress: PQ,
        rekeyedTo: PQ,
      }
    );
    expect(mockProbeSecretPresence).not.toHaveBeenCalled();
  });

  it.each([
    ['a post-quantum account', PQ],
    ['an account rekeyed to one', SOURCE],
  ])(
    'signTransaction without the opt-in throws PostQuantumUnsupportedError for %s and reads no key',
    async (_label, sender) => {
      const error = await SecureKeyManager.signTransaction(
        txn(sender),
        sender
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PostQuantumUnsupportedError);
      expect((error as Error).message).toBe(POST_QUANTUM_UNSUPPORTED_COPY);
      expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
    }
  );

  it('getSigningInfo names the post-quantum signer and its scheme', async () => {
    await expect(
      SecureKeyManager.getSigningInfo(PQ, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({ scheme: 'falcon', signingAccountId: 'pq-1' });
    await expect(
      SecureKeyManager.getSigningInfo(SOURCE, NetworkId.VOI_MAINNET)
    ).resolves.toMatchObject({
      scheme: 'falcon',
      signingAccountId: 'pq-1',
      authAddress: PQ,
    });
    expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  });

  it('WalletConnect eligibility includes a post-quantum account and one rekeyed to it, marked post-quantum', async () => {
    // The unknown-chain fallback still never offers a post-quantum record.
    expect(getSignableAccounts([falcon])).toEqual([]);
    const eligibility = await resolveProposalEligibility(
      [falcon, rekeyedToFalcon],
      [VOI_CHAIN_DATA.chainId]
    );
    expect(eligibility.map((e) => e.eligibleChains)).toEqual([
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
    ]);
    expect(eligibility.map((e) => e.postQuantumChains)).toEqual([
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
    ]);
    expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  });
});

describe('key reads', () => {
  it('SecureKeyManager.getPrivateKey refuses a post-quantum account', async () => {
    await expect(
      SecureKeyManager.getPrivateKey({ address: PQ, purpose: 'transaction' })
    ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
    expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  });

  it('revealPrivateKey refuses a post-quantum account', async () => {
    const unregister = registerFreshAuthPrompter(async () => true);
    try {
      const error = await withFreshAuth('export_private_key', (cap) =>
        SecureKeyManager.revealPrivateKey(falcon.id, cap)
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PostQuantumUnsupportedError);
      expect((error as Error).message).toBe(
        "Post-quantum accounts can't export a private key"
      );
    } finally {
      unregister();
    }
    expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  });

  // The refusal finds the record first: a wallet that can't be read, or an
  // id that isn't in it, refuses the export and reads no key.
  it.each([
    [
      'the wallet read fails',
      () => {
        mockGetCurrentWallet.mockResolvedValue(null);
        mockGetCurrentWalletConfirmed.mockRejectedValue(
          new Error('Wallet could not be read; try again')
        );
      },
    ],
    [
      'there is no wallet',
      () => {
        mockGetCurrentWallet.mockResolvedValue(null);
        mockGetCurrentWalletConfirmed.mockResolvedValue(null);
      },
    ],
    [
      'the account is not in the wallet',
      () => mockGetCurrentWallet.mockResolvedValue({ accounts: [ledger] }),
    ],
  ])(
    'revealPrivateKey refuses when %s, and reads no key',
    async (_c, arrange) => {
      arrange();
      const unregister = registerFreshAuthPrompter(async () => true);
      try {
        await expect(
          withFreshAuth('export_private_key', (cap) =>
            SecureKeyManager.revealPrivateKey(falcon.id, cap)
          )
        ).rejects.toThrow();
      } finally {
        unregister();
      }
      expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
    }
  );

  it('a refused post-quantum export leaves the approval unused for the next export', async () => {
    const standard = {
      ...rekeyedToFalcon,
      id: 'std-export',
      address: address(11),
    } as AccountMetadata;
    mockGetCurrentWallet.mockResolvedValue({ accounts: [falcon, standard] });
    const key = new Uint8Array(64).fill(3);
    mockStorageGetPrivateKey.mockResolvedValue(key);
    const unregister = registerFreshAuthPrompter(async () => true);
    try {
      const exported = await withFreshAuth(
        'export_private_key',
        async (cap) => {
          await expect(
            SecureKeyManager.revealPrivateKey(falcon.id, cap)
          ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
          // The approval allows one read; the refusal must not have used it.
          return SecureKeyManager.revealPrivateKey(standard.id, cap);
        }
      );
      expect(exported).toBe(key);
    } finally {
      unregister();
    }
    expect(mockStorageGetPrivateKey).toHaveBeenCalledTimes(1);
    expect(mockStorageGetPrivateKey).toHaveBeenCalledWith('std-export');
  });

  it('SimplifiedKeyManager refuses a post-quantum account', async () => {
    await expect(
      SimplifiedKeyManager.getPrivateKey({ address: PQ, purpose: 'export' })
    ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
    await expect(
      SimplifiedKeyManager.signTransaction(
        txn(PQ),
        PQ,
        undefined,
        NetworkId.VOI_MAINNET
      )
    ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
    expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  });

  it('the pairing proof refuses a post-quantum account before any key read', async () => {
    await expect(
      signPairingMessage(PQ, new TextEncoder().encode('pairing'))
    ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
    expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  });
});

describe('own-key custody', () => {
  it('own-key helpers exclude a post-quantum account', async () => {
    await expect(probeOwnKey(falcon)).resolves.toBe('absent');
    await expect(filterOwnKeyAccounts([falcon])).resolves.toEqual([]);
    await expect(findOwnKeySigner(PQ, [falcon])).resolves.toBeUndefined();
    await expect(holdsUsableOwnKey(falcon)).resolves.toBe(false);
    await expect(canTransferOwnKey(falcon)).resolves.toBe(false);
    await expect(filterAirgapSignableAccounts([falcon])).resolves.toEqual([]);
    expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  });
});

describe('rekey metadata', () => {
  it('rekey metadata refuses a post-quantum source', async () => {
    const manager = RekeyManager.getInstance();
    await expect(
      manager.rekeyToLedger(falcon, ledger as never, wallet as never)
    ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
    await expect(
      manager.rekeyToAirgap(falcon, airgap as never, wallet as never)
    ).rejects.toBeInstanceOf(PostQuantumUnsupportedError);
  });
});
