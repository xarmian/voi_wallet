/**
 * Rekeys to and from a post-quantum key at the transaction service.
 *
 * - A post-quantum record is a rekey target only when the caller says so
 *   (`postQuantumTarget`, which only the upgrade passes), and only once its
 *   slot is read back and re-derives its address (holdsUsableFalconKey).
 * - The upgrade's marker hook runs after signing and before submitting, with
 *   the signed transaction's id and last valid round; a throw from it cancels
 *   the send. A failed send keeps the original error as `cause`.
 * - Removing a rekey to a post-quantum key: the post-quantum key signs it (with
 *   the opt-in, at 3x the fee) and the account's own key must be usable.
 *
 * Only the network, the signing route, storage and the Falcon readiness are
 * mocked; the builders, the custody checks and the encodings are real.
 */
import algosdk from 'algosdk';
import { makeAccount, makeAddress } from '@/__tests__/fixtures/algorand';
import { AccountType } from '@/types/wallet';
import {
  NetworkId,
  TransactionExpiredError,
  TransactionRejectedError,
} from '@/types/network';

const mockMinFee = { value: 1000n };
let mockRekeyInfo: { isRekeyed: boolean; authAddress?: string } = {
  isRekeyed: false,
};
const mockFalconSenders = new Set<string>();
const mockSubmit = jest.fn();
const mockInspect = jest.fn();
const mockProbe = jest.fn(async (_id: string) => false);
const mockGetPrivateKey = jest.fn(async (_id: string): Promise<Uint8Array> => {
  throw new Error('no key');
});

jest.mock('@/services/network', () => {
  const svc = (networkId?: string) => ({
    getSuggestedParams: async () => ({
      flatFee: false,
      fee: 0n,
      minFee: mockMinFee.value,
      firstValid: 100n,
      lastValid: 1100n,
      genesisID: networkId === 'algorand-mainnet' ? 'mainnet-v1.0' : 'voi',
      genesisHash: new Uint8Array(32).fill(
        networkId === 'algorand-mainnet' ? 2 : 1
      ),
    }),
    getAccountBalance: async () => ({
      amount: 10_000_000n,
      minBalance: 100_000n,
      rekeyInfo: mockRekeyInfo,
    }),
    submitTransaction: (...args: unknown[]) => mockSubmit(...args),
    getCurrentNetworkId: () => networkId ?? 'voi-mainnet',
    estimateTransactionFee: async () => 1000,
  });
  return {
    __esModule: true,
    networkService: svc(),
    NetworkService: { getInstance: (id?: string) => svc(id) },
  };
});
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  __esModule: true,
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/services/ledger/transport', () => ({
  __esModule: true,
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({
  __esModule: true,
  ledgerAlgorandService: {},
}));
const mockSignTransaction = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  __esModule: true,
  SecureKeyManager: {
    resolveSigningRoute: jest.fn(async (address: string) =>
      mockFalconSenders.has(address)
        ? { kind: 'falcon', signingAccountId: 'pq', signingAddress: address }
        : { kind: 'software', signingAddress: address }
    ),
    getSigningInfo: jest.fn(async (sender: string) => ({
      signingAddress: sender,
    })),
    getLedgerSigningInfo: jest.fn(),
    signTransaction: (...args: unknown[]) => mockSignTransaction(...args),
  },
}));
const mockRecord = jest.fn(async () => {});
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: {
    validateNewTransaction: async () => [],
    recordTransaction: (...args: unknown[]) => mockRecord(...(args as [])),
  },
}));
let mockWalletAccounts: { id: string; address: string; type: string }[] = [];
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => mockWalletAccounts,
    getCurrentWallet: async () => ({ accounts: mockWalletAccounts }),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    probeSecretPresenceStrict: (id: string) => mockProbe(id),
    getPrivateKey: (id: string) => mockGetPrivateKey(id),
    inspectSecretSlot: (...args: unknown[]) => mockInspect(...args),
    clearPrivateKeyCache: () => {},
  },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: async () => true,
}));
jest.mock('@/services/remoteSigner/signingRouter', () => ({
  checkRemoteSigningRequired: () => ({ needsRemoteSigning: false }),
}));

import { TransactionService } from '@/services/transactions';
import { POST_QUANTUM_REKEY_COPY } from '@/services/secure/falcon/postQuantum';

const A = makeAccount('pq-rekey:source');
const F = makeAddress('pq-rekey:falcon');
const OTHER = makeAccount('pq-rekey:other');

const source = { id: 'src', address: A.addr, type: AccountType.STANDARD };
const falcon = { id: 'pq', address: F, type: AccountType.FALCON };

/** The mocked signer returns a real signed encoding of what it was given. */
function signForReal() {
  mockSignTransaction.mockImplementation(async (txn: algosdk.Transaction) =>
    txn.signTxn(OTHER.sk)
  );
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockFalconSenders.clear();
  mockRekeyInfo = { isRekeyed: false };
  mockSubmit.mockReset();
  mockSubmit.mockResolvedValue({ txId: 'TXID', confirmed: true });
  mockInspect.mockReset();
  mockInspect.mockResolvedValue({ state: 'key-matches', vault: 'unlocked' });
  mockProbe.mockReset();
  mockProbe.mockResolvedValue(false);
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockRejectedValue(new Error('no key'));
  mockSignTransaction.mockReset();
  mockRecord.mockClear();
  mockWalletAccounts = [source, falcon];
  TransactionService.resetForWipe();
});

afterEach(() => {
  jest.restoreAllMocks();
});

const REFUSED =
  'The account receiving signing authority has no key in this wallet. Rekey cancelled.';

describe('a post-quantum rekey target', () => {
  it('is refused without postQuantumTarget, even when its key reads back', async () => {
    await expect(TransactionService.assertSignsAfterRekey(F)).rejects.toThrow(
      REFUSED
    );
    await expect(
      TransactionService.buildRekeyTransaction({
        fromAddress: A.addr,
        rekeyToAddress: F,
        networkId: NetworkId.VOI_MAINNET,
      })
    ).rejects.toThrow(REFUSED);
  });

  it('is admitted with postQuantumTarget once its slot re-derives its address', async () => {
    await expect(
      TransactionService.assertSignsAfterRekey(F, true)
    ).resolves.toBeUndefined();
    expect(mockInspect).toHaveBeenCalledWith('pq', F, 'falcon');

    const { txn } = await TransactionService.buildRekeyTransaction({
      fromAddress: A.addr,
      rekeyToAddress: F,
      networkId: NetworkId.VOI_MAINNET,
      postQuantumTarget: true,
    });
    expect(txn.rekeyTo?.toString()).toBe(F);
    // A's ed25519 key signs it: the normal fee.
    expect(txn.fee).toBe(mockMinFee.value);
  });

  it.each(['key-other', 'empty', 'occupied-unreadable'])(
    'is refused with postQuantumTarget when its slot reads %s',
    async (state) => {
      mockInspect.mockResolvedValue({ state, vault: 'unlocked' });
      await expect(
        TransactionService.assertSignsAfterRekey(F, true)
      ).rejects.toThrow(REFUSED);
    }
  );

  it('is refused with postQuantumTarget when the slot read fails', async () => {
    mockInspect.mockRejectedValue(new Error('keychain timeout'));
    await expect(
      TransactionService.assertSignsAfterRekey(F, true)
    ).rejects.toThrow(REFUSED);
  });

  it('is never a valid target for the screen validation', async () => {
    const errors = await TransactionService.validateRekeyTransaction(
      A.addr,
      F,
      { accounts: mockWalletAccounts },
      NetworkId.VOI_MAINNET
    );
    expect(errors).toContain(
      'Target address must be an account whose key you hold, a Ledger, or an airgap signer account in your wallet'
    );
    expect(mockInspect).not.toHaveBeenCalled();
  });
});

describe('sendRekeyTransaction with a marker hook', () => {
  const params = {
    fromAddress: A.addr,
    rekeyToAddress: F,
    networkId: NetworkId.VOI_MAINNET,
    postQuantumTarget: true as const,
  };

  it('calls the hook with the signed transaction id and last valid round, before submitting', async () => {
    signForReal();
    const beforeSubmit = jest.fn(
      async (_facts: { txId: string; lastValid: bigint }) => {}
    );

    await TransactionService.sendRekeyTransaction(
      params,
      { address: A.addr },
      undefined,
      undefined,
      { beforeSubmit }
    );

    const signed = await mockSignTransaction.mock.results[0].value;
    const decoded = algosdk.decodeSignedTransaction(signed);
    expect(beforeSubmit).toHaveBeenCalledWith({
      txId: decoded.txn.txID(),
      lastValid: decoded.txn.lastValid,
    });
    expect(typeof beforeSubmit.mock.calls[0][0].lastValid).toBe('bigint');
    expect(beforeSubmit.mock.invocationCallOrder[0]).toBeLessThan(
      mockSubmit.mock.invocationCallOrder[0]
    );
  });

  it('re-reads the target key before the hook and refuses if it no longer reads', async () => {
    signForReal();
    const beforeSubmit = jest.fn(async () => {});
    mockInspect
      .mockResolvedValueOnce({ state: 'key-matches', vault: 'unlocked' })
      .mockResolvedValue({ state: 'key-other', vault: 'unlocked' });

    await expect(
      TransactionService.sendRekeyTransaction(
        params,
        { address: A.addr },
        undefined,
        undefined,
        { beforeSubmit }
      )
    ).rejects.toThrow();
    expect(beforeSubmit).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('a hook that throws cancels the send with nothing submitted', async () => {
    signForReal();
    const beforeSubmit = jest.fn(async () => {
      throw new Error('marker write failed');
    });

    await expect(
      TransactionService.sendRekeyTransaction(
        params,
        { address: A.addr },
        undefined,
        undefined,
        { beforeSubmit }
      )
    ).rejects.toThrow('marker write failed');
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('a failed send keeps its message and carries the original error as cause', async () => {
    signForReal();
    const expired = new TransactionExpiredError('TXID', 1100n);
    mockSubmit.mockRejectedValue(expired);

    const error = await TransactionService.sendRekeyTransaction(
      params,
      { address: A.addr },
      undefined,
      undefined,
      { beforeSubmit: async () => {} }
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      `Rekey transaction failed: ${expired.message}`
    );
    expect((error as Error).cause).toBe(expired);
  });

  it('a rejection read as a cancellation still carries the rejection as cause', async () => {
    signForReal();
    const rejected = new TransactionRejectedError('TXID', 'overspend');
    mockSubmit.mockRejectedValue(rejected);

    const error = await TransactionService.sendRekeyTransaction(
      params,
      { address: A.addr },
      undefined,
      undefined,
      { beforeSubmit: async () => {} }
    ).catch((e: unknown) => e);

    expect((error as Error).cause).toBe(rejected);
  });
});

describe('removing a rekey to a post-quantum key', () => {
  // Green from the start: the signing route and the fee already follow the
  // post-quantum signer; these pin it.
  beforeEach(() => {
    mockFalconSenders.add(A.addr);
    signForReal();
  });

  it('the post-quantum key signs it with the opt-in, at 3x the fee', async () => {
    await TransactionService.sendRekeyReverseTransaction(
      { fromAddress: A.addr, networkId: NetworkId.VOI_MAINNET },
      { address: A.addr },
      undefined,
      undefined,
      { allowPostQuantum: true }
    );

    const [txn, , , , , opts] = mockSignTransaction.mock.calls[0];
    expect(opts).toEqual(expect.objectContaining({ allowPostQuantum: true }));
    expect((txn as algosdk.Transaction).rekeyTo?.toString()).toBe(A.addr);
    expect((txn as algosdk.Transaction).fee).toBeGreaterThanOrEqual(
      3n * mockMinFee.value
    );
  });

  it('passes the screen validation: the post-quantum key in this wallet controls the account', async () => {
    mockRekeyInfo = { isRekeyed: true, authAddress: F };
    const errors = await TransactionService.validateRekeyTransaction(
      A.addr,
      A.addr,
      { accounts: mockWalletAccounts },
      NetworkId.VOI_MAINNET
    );
    expect(errors).toEqual([]);
  });

  it('still fails the screen validation when the controlling key is not in this wallet', async () => {
    mockRekeyInfo = { isRekeyed: true, authAddress: OTHER.addr };
    const errors = await TransactionService.validateRekeyTransaction(
      A.addr,
      A.addr,
      { accounts: mockWalletAccounts },
      NetworkId.VOI_MAINNET
    );
    expect(errors.join('\n')).toMatch(
      /You need this controlling account in your wallet/
    );
  });

  it("fails the screen validation, saying the key is missing, when the post-quantum key's slot doesn't re-derive it", async () => {
    mockRekeyInfo = { isRekeyed: true, authAddress: F };
    mockInspect.mockResolvedValue({ state: 'empty', vault: 'unlocked' });
    const errors = await TransactionService.validateRekeyTransaction(
      A.addr,
      A.addr,
      { accounts: mockWalletAccounts },
      NetworkId.VOI_MAINNET
    );
    expect(errors).toContain(
      `Account is rekeyed to ${F.slice(0, 8)}..., a post-quantum key in this wallet, but it can't sign on this device right now. Its key may be missing or not match, or post-quantum keys may not be available on this device.`
    );
    expect(errors.join('\n')).not.toMatch(
      /You need this controlling account in your wallet/
    );
  });

  it('fails the screen validation, saying so, when the controller is here only as a watch account', async () => {
    mockRekeyInfo = { isRekeyed: true, authAddress: F };
    mockWalletAccounts = [
      source,
      { id: 'w', address: F, type: AccountType.WATCH },
    ];
    const errors = await TransactionService.validateRekeyTransaction(
      A.addr,
      A.addr,
      { accounts: mockWalletAccounts },
      NetworkId.VOI_MAINNET
    );
    expect(errors).toContain(
      `Account is rekeyed to ${F.slice(0, 8)}..., which is in this wallet only as a watch account, so it can't sign.`
    );
  });

  it('a post-quantum account is never a rekey source, even when another post-quantum key controls it', async () => {
    const F2 = makeAddress('pq-rekey:falcon-2');
    mockWalletAccounts = [
      source,
      falcon,
      { id: 'pq2', address: F2, type: AccountType.FALCON },
    ];
    mockRekeyInfo = { isRekeyed: true, authAddress: F2 };
    const errors = await TransactionService.validateRekeyTransaction(
      F,
      A.addr,
      { accounts: mockWalletAccounts },
      NetworkId.VOI_MAINNET
    );
    expect(errors).toContain(POST_QUANTUM_REKEY_COPY);
  });

  it("is refused when the account's own key isn't usable", async () => {
    mockWalletAccounts = [
      { id: 'src', address: A.addr, type: AccountType.REKEYED },
      falcon,
    ];
    mockProbe.mockResolvedValue(true);
    mockGetPrivateKey.mockRejectedValue(new Error('no key'));

    await expect(
      TransactionService.sendRekeyReverseTransaction(
        { fromAddress: A.addr, networkId: NetworkId.VOI_MAINNET },
        { address: A.addr },
        undefined,
        undefined,
        { allowPostQuantum: true }
      )
    ).rejects.toThrow();
    expect(mockSubmit).not.toHaveBeenCalled();
  });
});
