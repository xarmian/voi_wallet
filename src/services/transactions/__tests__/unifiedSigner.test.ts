import {
  chainIdFor,
  DEFAULT_NETWORK_ID,
  NETWORK_CONFIGURATIONS,
  setCustomNetworks,
} from '@/services/network/config';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
/**
 * Unit tests for src/services/transactions/unifiedSigner.ts (TASK-154).
 *
 * Scope: the routing / callback-wiring / error-propagation contract of
 * `UnifiedTransactionSigner.signTransaction`. Every transaction `type` is routed
 * to a distinct private handler, and each handler forwards a fixed set of
 * progress callbacks and either resolves a `UnifiedSigningResult` or throws into
 * the single top-level catch. These tests pin all of that behaviour.
 *
 * SECURITY / DR-3 (non-negotiable): the SIGNING SURFACE is REAL. We never
 * fabricate a private key or a signature. The only things mocked are the LEAF
 * transports that a unit test cannot (and must not) exercise:
 *   - `TransactionService.*` — the network-submitting standard/rekey senders,
 *   - `NetworkService` — algod (suggested params / submit / confirm),
 *   - `SecureKeyManager.signTransaction` — the secure-storage + rekey-lookup +
 *     Ledger transport wrapper. Its mock signs with a REAL algosdk secret key
 *     drawn from the shared deterministic fixtures, so the bytes it returns are
 *     genuine Ed25519 signatures (verified below via algosdk/tweetnacl), NOT
 *     hand-rolled placeholder bytes. This mirrors the source's own
 *     `algosdk.signTransaction(txn, privateKey)` call at the point where the key
 *     leaves secure storage.
 *
 * No mnemonic / secret key from the fixtures is ever logged.
 */

import algosdk from 'algosdk';
import { errorKind } from '@/utils/logRedaction';
import nacl from 'tweetnacl';
import { Buffer } from 'buffer';

import {
  makeAccount,
  paymentTxn,
  SUGGESTED_PARAMS,
} from '@/__tests__/fixtures/algorand';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { resolveV1Chain } from '@/services/walletconnect/v1/config';
import { createSignTxnResponse } from '@/services/walletconnect/v1/protocol';

// ---------------------------------------------------------------------------
// Leaf-transport mocks (see DR-3 note above). Declared before importing the
// module under test so jest's hoisting wires them in.
// ---------------------------------------------------------------------------

jest.mock('@/services/transactions', () => ({
  TransactionService: {
    sendTransaction: jest.fn(),
    sendRekeyTransaction: jest.fn(),
    sendRekeyReverseTransaction: jest.fn(),
    estimateTransactionCost: jest.fn(),
    validateTransaction: jest.fn(),
  },
}));

// The live-session lookup the signer re-checks the binding against (DR-5). The
// per-test approved set is driven through `liveApprovedAccounts` below.
const mockGetApprovedAccountsForChain = jest.fn<string[], [string, string]>();
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: jest.fn(() => ({
      getApprovedAccountsForChain: mockGetApprovedAccountsForChain,
    })),
  },
}));

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signTransaction: jest.fn(),
    resolveSigningRoute: jest.fn(),
  },
}));

jest.mock('@/services/secure/AccountSecureStorage', () => {
  const actual = jest.requireActual('@/services/secure/AccountSecureStorage');
  jest.spyOn(actual.AccountSecureStorage, 'clearPrivateKeyCache');
  return actual;
});

jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));

// Import AFTER the mocks are registered.
import {
  UnifiedTransactionSigner,
  RemoteSignerRequiredError,
  UnifiedSigningCallbacks,
  UnifiedTransactionRequest,
  WalletConnectSessionBinding,
} from '../unifiedSigner';
import { TransactionService } from '@/services/transactions';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { NetworkService } from '@/services/network';

// Typed handles onto the mocks.
const mockTxService = TransactionService as unknown as {
  sendTransaction: jest.Mock;
  sendRekeyTransaction: jest.Mock;
  sendRekeyReverseTransaction: jest.Mock;
};
const mockSignTransaction =
  SecureKeyManager.signTransaction as unknown as jest.Mock;
const mockResolveSigningRoute =
  SecureKeyManager.resolveSigningRoute as unknown as jest.Mock;
const mockClearCache =
  AccountSecureStorage.clearPrivateKeyCache as unknown as jest.Mock;
const mockGetInstance = NetworkService.getInstance as unknown as jest.Mock;

// ---------------------------------------------------------------------------
// Real-crypto signing registry: maps an address -> its REAL algosdk secret key.
// The SecureKeyManager mock signs with the registered key via algosdk, so every
// signature these tests assert against is genuine (no fabricated bytes).
// ---------------------------------------------------------------------------

const keyRegistry = new Map<string, Uint8Array>();

// Models the on-chain rekey resolution that the REAL SecureKeyManager performs:
// maps a rekeyed account's address -> the authority address whose key actually
// signs. The signTransaction mock consults this so a test can prove the source
// passes the SENDER (and the authority key resolves internally), exactly as the
// production keyManager does via getAccountRekeyInfo.
const rekeyRegistry = new Map<string, string>();

/** Real single-sig signature over `txn` using the fixture key for `address`. */
function realSign(txn: algosdk.Transaction, address: string): Uint8Array {
  const sk = keyRegistry.get(address);
  if (!sk) {
    throw new Error(`test setup: no fixture key registered for ${address}`);
  }
  return algosdk.signTransaction(txn, sk).blob;
}

/** Independently verify a signed-txn blob really is signed by `address`. */
function blobIsSignedBy(blob: Uint8Array, address: string): boolean {
  const decoded = algosdk.decodeSignedTransaction(blob);
  const pk = algosdk.decodeAddress(address).publicKey;
  return nacl.sign.detached.verify(decoded.txn.bytesToSign(), decoded.sig!, pk);
}

/** Build a minimal account object of a given type from a fixture account. */
function accountOf(
  label: string,
  type: AccountType
): { address: string; type: AccountType; publicKey: Uint8Array } {
  const acct = makeAccount(label);
  keyRegistry.set(acct.addr, acct.sk);
  return { address: acct.addr, type, publicKey: acct.pk };
}

/** base64 of an unsigned transaction (the WalletConnect wire shape). */
function unsignedB64(txn: algosdk.Transaction): string {
  return Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64');
}

// ---------------------------------------------------------------------------
// Chain-binding helpers (DR-7 / DR-14).
//
// The shared fixtures deliberately use an all-zero, obviously-fake genesis hash,
// which algosdk omits from the canonical encoding entirely — so a fixture txn
// decodes with `genesisHash: undefined` and belongs to no network. That is
// exactly right for the UNBOUND (in-app) tests, and exactly wrong for the bound
// ones, which need REAL network identities. These builders read them from
// `NETWORK_CONFIGURATIONS`, the same source the signer binds against.
// ---------------------------------------------------------------------------

function paramsFor(networkId: NetworkId): algosdk.SuggestedParams {
  const config = NETWORK_CONFIGURATIONS[networkId];
  return {
    fee: 1000,
    firstValid: 1,
    lastValid: 1001,
    genesisID: config.genesisId,
    genesisHash: new Uint8Array(Buffer.from(config.genesisHash, 'base64')),
    flatFee: true,
    minFee: 1000,
  };
}

/** Payment transaction carrying a REAL network identity. */
function payOn(
  networkId: NetworkId,
  sender: string,
  amount: number
): algosdk.Transaction {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount,
    suggestedParams: paramsFor(networkId),
  });
}

const chainIdOf = (networkId: NetworkId): string =>
  chainIdFor(NETWORK_CONFIGURATIONS[networkId]);

/**
 * What the LIVE session currently approves, as the signer's DR-5 revalidation
 * would see it. `bindingFor` keeps it in step with the snapshot by default; a
 * test that wants a session which changed mid-flow overwrites it afterwards.
 */
let liveApprovedAccounts: string[] = [];

/** A session binding approving `addresses` on `networkId`'s chain (CAIP-10). */
function bindingFor(
  networkId: NetworkId,
  addresses: string[]
): WalletConnectSessionBinding {
  const chainId = chainIdOf(networkId);
  const approvedAccounts = addresses.map((address) => `${chainId}:${address}`);
  liveApprovedAccounts = [...approvedAccounts];
  return {
    topic: 'topic-under-test',
    chainId,
    networkId,
    approvedAccounts,
  };
}

// ---------------------------------------------------------------------------
// Small-order public keys: anyone can make a signature tweetnacl accepts for
// one of these, with no secret key.
// ---------------------------------------------------------------------------

const SMALL_ORDER_KEYS = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
].flatMap((hex) =>
  [0, 0x80].map((sign) => {
    const key = new Uint8Array(Buffer.from(hex, 'hex'));
    key[31] |= sign;
    return key;
  })
);

/** A point of order 8; unlike the all-zero key, algosdk encodes it in full. */
const SMALL_ORDER_KEY = SMALL_ORDER_KEYS[4];
const SMALL_ORDER_ADDR = algosdk.encodeAddress(SMALL_ORDER_KEY);

/**
 * Vary the message through `messageFor(n)` until tweetnacl accepts a signature
 * made of a small-order R and S = 0 for SMALL_ORDER_KEY.
 */
function forgeSignature(messageFor: (n: number) => Uint8Array): {
  n: number;
  signature: Uint8Array;
} {
  for (let n = 0; n < 100; n++) {
    const message = messageFor(n);
    // Not the all-zero R: algosdk drops an all-zero signature when encoding.
    for (const r of SMALL_ORDER_KEYS.slice(1)) {
      const signature = new Uint8Array(64);
      signature.set(r);
      if (nacl.sign.detached.verify(message, signature, SMALL_ORDER_KEY)) {
        return { n, signature };
      }
    }
  }
  throw new Error('test setup: no forgery found within the search bound');
}

/** Drain the microtask queue (and one macrotask tick) so awaited work settles. */
const flushMicrotasks = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

/** Fixture algod stub used by the keyreg / appl paths. */
function makeAlgod(overrides: Record<string, unknown> = {}) {
  return {
    getSuggestedParams: jest.fn().mockResolvedValue({
      fee: 1000,
      firstValid: 1,
      lastValid: 1001,
      genesisID: 'voi-test-v1',
      genesisHash: new Uint8Array(32),
      flatFee: true,
      minFee: 1000,
    }),
    submitTransaction: jest
      .fn()
      .mockResolvedValue({ txId: 'TXID_NETWORK', confirmed: true }),
    ...overrides,
  };
}

/**
 * Install a signer leaf that suspends: each call parks until its release fn is
 * invoked, then resolves with a REAL signature. Lets a test observe how many
 * leaf calls are in-flight before any completes (parallel vs sequential proof).
 */
function installGatedSigner(): { releases: (() => void)[] } {
  const releases: (() => void)[] = [];
  mockSignTransaction.mockImplementation(
    (txn: algosdk.Transaction, address: string) =>
      new Promise<Uint8Array>((resolve) => {
        releases.push(() => resolve(realSign(txn, address)));
      })
  );
  return { releases };
}

/**
 * Callback recorder: every callback is a jest.fn AND appends its name to a
 * shared `order` array, so ordering assertions are possible.
 */
function makeCallbacks(): {
  cb: UnifiedSigningCallbacks;
  order: string[];
  fns: Record<string, jest.Mock>;
} {
  const order: string[] = [];
  const fns: Record<string, jest.Mock> = {};
  const names = [
    'onAuthStart',
    'onAuthSuccess',
    'onAuthError',
    'onSigningStart',
    'onLedgerPrompt',
    'onLedgerSigned',
    'onLedgerRejected',
    'onNetworkSubmit',
    'onNetworkConfirmed',
    'onNetworkError',
    'onError',
    'onComplete',
  ];
  const cb: Record<string, jest.Mock> = {};
  for (const name of names) {
    const fn = jest.fn(() => {
      order.push(name);
    });
    fns[name] = fn;
    cb[name] = fn;
  }
  return { cb: cb as UnifiedSigningCallbacks, order, fns };
}

let signer: UnifiedTransactionSigner;

afterEach(() => setActiveNetworkResolver(() => DEFAULT_NETWORK_ID));

beforeEach(() => {
  keyRegistry.clear();
  rekeyRegistry.clear();
  liveApprovedAccounts = [];
  mockGetApprovedAccountsForChain.mockImplementation(
    () => liveApprovedAccounts
  );
  signer = new UnifiedTransactionSigner();
  // What the real resolver says for a WATCH account that isn't rekeyed.
  mockResolveSigningRoute.mockResolvedValue({
    kind: 'unavailable',
    reason: 'Cannot sign transactions for watch-only accounts',
  });

  // Default happy-path leaf behaviour (clearMocks resets call data each test).
  mockTxService.sendTransaction.mockResolvedValue({
    txId: 'TXID_STANDARD',
    confirmed: true,
  });
  mockTxService.sendRekeyTransaction.mockResolvedValue({
    txId: 'TXID_REKEY',
    confirmed: true,
  });
  mockTxService.sendRekeyReverseTransaction.mockResolvedValue({
    txId: 'TXID_REKEY_REV',
    confirmed: false,
  });

  // Real signing at the secure-storage boundary. Resolves rekey authority the
  // way the production SecureKeyManager does: if `address` is a rekeyed account,
  // sign with the mapped authority's key; otherwise sign with `address` itself.
  mockSignTransaction.mockImplementation(
    async (txn: algosdk.Transaction, address: string) =>
      realSign(txn, rekeyRegistry.get(address) ?? address)
  );

  // Default algod stub for keyreg / appl paths.
  mockGetInstance.mockReturnValue({
    getSuggestedParams: jest.fn().mockResolvedValue({
      fee: 1000,
      firstValid: 1,
      lastValid: 1001,
      genesisID: 'voi-test-v1',
      genesisHash: new Uint8Array(32),
      flatFee: true,
      minFee: 1000,
    }),
    submitTransaction: jest
      .fn()
      .mockResolvedValue({ txId: 'TXID_NETWORK', confirmed: true }),
  });
});

// ===========================================================================
// Routing: standard transfers (voi/asa/arc200/arc72 -> TransactionService)
// ===========================================================================

describe('signTransaction — standard transfer routing', () => {
  const transferParams = {
    toAddress: 'ignored-by-mock',
    amount: 1000,
  } as unknown as UnifiedTransactionRequest['transferParams'];

  it.each([
    'voi_transfer',
    'asa_transfer',
    'arc200_transfer',
    'arc72_transfer',
  ] as const)(
    'routes %s to TransactionService.sendTransaction and returns its result',
    async (type) => {
      const account = accountOf(`std-${type}`, AccountType.STANDARD);
      const result = await signer.signTransaction({
        type,
        account,
        pin: '1234',
        transferParams,
      });

      expect(mockTxService.sendTransaction).toHaveBeenCalledTimes(1);
      // Only this handler was routed to — never the rekey senders.
      expect(mockTxService.sendRekeyTransaction).not.toHaveBeenCalled();
      expect(mockTxService.sendRekeyReverseTransaction).not.toHaveBeenCalled();

      // Params, account, and pin are forwarded verbatim.
      const [passedParams, passedAccount, passedPin] =
        mockTxService.sendTransaction.mock.calls[0];
      expect(passedParams).toBe(transferParams);
      expect(passedAccount).toBe(account);
      expect(passedPin).toBe('1234');

      expect(result).toEqual({
        success: true,
        transactionId: 'TXID_STANDARD',
        confirmed: true,
      });
    }
  );

  it('forwards progress callbacks to the underlying sender', async () => {
    const account = accountOf('std-cb', AccountType.STANDARD);
    const { cb, fns } = makeCallbacks();

    // Drive the callbacks the sender is expected to invoke.
    mockTxService.sendTransaction.mockImplementationOnce(
      async (_p, _a, _pin, senderCallbacks) => {
        senderCallbacks.onLedgerPrompt?.({ index: 1, total: 1 });
        senderCallbacks.onLedgerSigned?.({ index: 1, total: 1 });
        senderCallbacks.onNetworkSubmit?.();
        senderCallbacks.onNetworkConfirmed?.('TXID_STANDARD', true);
        return { txId: 'TXID_STANDARD', confirmed: true };
      }
    );

    await signer.signTransaction(
      { type: 'voi_transfer', account, transferParams },
      cb
    );

    expect(fns.onLedgerPrompt).toHaveBeenCalledWith({ index: 1, total: 1 });
    expect(fns.onLedgerSigned).toHaveBeenCalledWith({ index: 1, total: 1 });
    expect(fns.onNetworkSubmit).toHaveBeenCalledTimes(1);
    expect(fns.onNetworkConfirmed).toHaveBeenCalledWith('TXID_STANDARD', true);
    // onLedgerRejected is wired but not invoked on the happy path.
    expect(fns.onLedgerRejected).not.toHaveBeenCalled();
  });

  it('passes through `confirmed: false` (submitted-but-pending, not a failure)', async () => {
    const account = accountOf('std-pending', AccountType.STANDARD);
    mockTxService.sendTransaction.mockResolvedValueOnce({
      txId: 'TXID_PENDING',
      confirmed: false,
    });

    const result = await signer.signTransaction({
      type: 'voi_transfer',
      account,
      transferParams,
    });

    expect(result.success).toBe(true);
    expect(result.confirmed).toBe(false);
    expect(result.transactionId).toBe('TXID_PENDING');
  });

  it('propagates a sender failure into a failResult (no throw)', async () => {
    const account = accountOf('std-fail', AccountType.STANDARD);
    const boom = new Error('network down');
    mockTxService.sendTransaction.mockRejectedValueOnce(boom);
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      { type: 'voi_transfer', account, transferParams },
      cb
    );

    expect(result).toEqual({ success: false, error: boom });
    expect(fns.onError).toHaveBeenCalledWith(boom);
    // onComplete still fires, with the failure result.
    expect(fns.onComplete).toHaveBeenCalledWith({
      success: false,
      error: boom,
    });
  });
});

// ===========================================================================
// Routing: rekey / reverse-rekey
// ===========================================================================

describe('signTransaction — rekey routing', () => {
  it('routes `rekey` to sendRekeyTransaction with the target address', async () => {
    const account = accountOf('rekey', AccountType.STANDARD);
    const target = makeAccount('rekey-target').addr;

    const result = await signer.signTransaction({
      type: 'rekey',
      account,
      pin: '9999',
      rekeyParams: {
        fromAddress: account.address,
        rekeyToAddress: target,
        note: 'go',
      },
    });

    expect(mockTxService.sendRekeyTransaction).toHaveBeenCalledTimes(1);
    expect(mockTxService.sendRekeyReverseTransaction).not.toHaveBeenCalled();
    const [params, acct, pin] =
      mockTxService.sendRekeyTransaction.mock.calls[0];
    expect(params).toMatchObject({
      fromAddress: account.address,
      rekeyToAddress: target,
      note: 'go',
    });
    expect(acct).toEqual({ address: account.address });
    expect(pin).toBe('9999');
    expect(result).toEqual({
      success: true,
      transactionId: 'TXID_REKEY',
      confirmed: true,
    });
  });

  it('routes `rekey_reverse` to sendRekeyReverseTransaction', async () => {
    const account = accountOf('rekey-rev', AccountType.STANDARD);

    const result = await signer.signTransaction({
      type: 'rekey_reverse',
      account,
      rekeyParams: { fromAddress: account.address },
    });

    expect(mockTxService.sendRekeyReverseTransaction).toHaveBeenCalledTimes(1);
    expect(mockTxService.sendRekeyTransaction).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      transactionId: 'TXID_REKEY_REV',
      confirmed: false,
    });
  });

  it('fails a `rekey` missing its target address (validation)', async () => {
    const account = accountOf('rekey-notarget', AccountType.STANDARD);

    const result = await signer.signTransaction({
      type: 'rekey',
      account,
      rekeyParams: { fromAddress: account.address },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/target rekey address required/i);
    expect(mockTxService.sendRekeyTransaction).not.toHaveBeenCalled();
  });

  it('propagates a rekey sender failure', async () => {
    const account = accountOf('rekey-fail', AccountType.STANDARD);
    const boom = new Error('rekey rejected');
    mockTxService.sendRekeyTransaction.mockRejectedValueOnce(boom);

    const result = await signer.signTransaction({
      type: 'rekey',
      account,
      rekeyParams: {
        fromAddress: account.address,
        rekeyToAddress: makeAccount('rekey-fail-target').addr,
      },
    });

    expect(result).toEqual({ success: false, error: boom });
  });
});

// ===========================================================================
// Routing: WalletConnect / batch — local (parallel) vs Ledger (sequential)
// ===========================================================================

describe('signTransaction — a post-quantum account', () => {
  it('an in-app batch whose signer is post-quantum refuses whole before anything is signed', async () => {
    // The batch resolves each sender's route before any key is touched; an
    // in-app batch (no session) can't decline one entry, so it refuses.
    const { PostQuantumUnsupportedError, POST_QUANTUM_UNSUPPORTED_COPY } =
      jest.requireActual(
        '@/services/secure/falcon/postQuantum'
      ) as typeof import('@/services/secure/falcon/postQuantum');
    const account = accountOf('batch-pq', AccountType.FALCON);
    mockResolveSigningRoute.mockResolvedValue({
      kind: 'falcon',
      signingAccountId: 'pq',
      signingAddress: account.address,
    });

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      walletConnectParams: {
        transactions: [
          { txn: unsignedB64(paymentTxn(account.address, { amount: 1 })) },
        ],
        reviewedSigners: [account.address],
        sessionBinding: null,
      },
    });

    expect(mockSignTransaction).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
    expect(result.error?.message).toBe(POST_QUANTUM_UNSUPPORTED_COPY);
  });

  it('a signer refusal from the key manager keeps its type (not a device error)', async () => {
    const { PostQuantumUnsupportedError } = jest.requireActual(
      '@/services/secure/falcon/postQuantum'
    ) as typeof import('@/services/secure/falcon/postQuantum');
    const account = accountOf('batch-pq-late', AccountType.STANDARD);
    mockSignTransaction.mockRejectedValue(new PostQuantumUnsupportedError());

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      walletConnectParams: {
        transactions: [
          { txn: unsignedB64(paymentTxn(account.address, { amount: 1 })) },
        ],
        reviewedSigners: [account.address],
        sessionBinding: null,
      },
    });

    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(result.error).toBeInstanceOf(PostQuantumUnsupportedError);
  });
});

describe('signTransaction — batch routing (local vs ledger)', () => {
  it('signs a standard-account batch in parallel with REAL signatures', async () => {
    const account = accountOf('batch-std', AccountType.STANDARD);
    const txns = [
      paymentTxn(account.address, { amount: 1 }),
      paymentTxn(account.address, { amount: 2 }),
    ];
    const { cb, fns } = makeCallbacks();

    // Gate the signer so we can observe dispatch concurrency before completion.
    const { releases } = installGatedSigner();

    const pending = signer.signTransaction(
      {
        type: 'batch_transaction',
        account,
        pin: '1234',
        walletConnectParams: {
          transactions: txns.map((t) => ({ txn: unsignedB64(t) })),
          reviewedSigners: [account.address],
          sessionBinding: null,
        },
      },
      cb
    );

    // PARALLEL: both leaf calls are dispatched (in-flight) before EITHER resolves.
    // A serialized software signer would have started only the first call here.
    await flushMicrotasks();
    expect(mockSignTransaction).toHaveBeenCalledTimes(2);
    releases.forEach((release) => release());

    const result = await pending;
    expect(result.success).toBe(true);
    const signed = result.signedTransactions as string[];
    expect(signed).toHaveLength(2);

    // Each returned blob must be a genuine signature by the account AND wrap the
    // SAME transaction (by txID) at the SAME index as its input — this rejects a
    // signer that signs one txn twice, drops one, or reorders the outputs.
    expect(mockSignTransaction).toHaveBeenCalledTimes(2);
    signed.forEach((b64, i) => {
      const blob = new Uint8Array(Buffer.from(b64, 'base64'));
      expect(blobIsSignedBy(blob, account.address)).toBe(true);
      const decoded = algosdk.decodeSignedTransaction(blob);
      expect(decoded.txn.txID()).toBe(txns[i].txID());
    });
    // The two outputs are distinct transactions (not the same one signed twice).
    expect(new Set(signed).size).toBe(2);

    // Standard path = parallel: ONE aggregate prompt, ONE aggregate signed.
    expect(fns.onLedgerPrompt).toHaveBeenCalledTimes(1);
    expect(fns.onLedgerPrompt).toHaveBeenCalledWith({ index: 1, total: 2 });
    expect(fns.onLedgerSigned).toHaveBeenCalledTimes(1);
    expect(fns.onLedgerSigned).toHaveBeenCalledWith({ index: 2, total: 2 });
    expect(fns.onNetworkSubmit).toHaveBeenCalledTimes(1);

    // Cache is cleared for security once signing completes.
    expect(mockClearCache).toHaveBeenCalled();
  });

  it('signs a Ledger-account batch sequentially (per-index prompts)', async () => {
    const account = accountOf('batch-ledger', AccountType.LEDGER);
    const txns = [
      paymentTxn(account.address, { amount: 1 }),
      paymentTxn(account.address, { amount: 2 }),
    ];
    const { cb, fns } = makeCallbacks();

    // Gate the signer to prove strict sequencing (Ledger hardware constraint).
    const { releases } = installGatedSigner();

    // Ledger flow passes pin=undefined to the signer leaf.
    const pending = signer.signTransaction(
      {
        type: 'walletconnect_batch',
        account,
        walletConnectParams: {
          transactions: txns.map((t) => ({ txn: unsignedB64(t) })),
          reviewedSigners: [account.address],
          sessionBinding: null,
        },
      },
      cb
    );

    // SEQUENTIAL: only the FIRST leaf call has started; the loop awaits it before
    // dispatching the second. A concurrent implementation would already show 2.
    await flushMicrotasks();
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    releases[0]();
    await flushMicrotasks();
    expect(mockSignTransaction).toHaveBeenCalledTimes(2);
    releases[1]();

    const result = await pending;
    expect(result.success).toBe(true);
    const signed = result.signedTransactions as string[];
    expect(signed).toHaveLength(2);

    // The Ledger leaf is hit exactly once per transaction, in ARRAY ORDER, each
    // time for OUR signer address, with pin=undefined (Ledger supplies no PIN),
    // and carrying the matching input transaction.
    expect(mockSignTransaction).toHaveBeenCalledTimes(2);
    mockSignTransaction.mock.calls.forEach((call, i) => {
      const [txn, signerAddress, pin] = call;
      expect((txn as algosdk.Transaction).txID()).toBe(txns[i].txID());
      expect(signerAddress).toBe(account.address);
      expect(pin).toBeUndefined();
    });

    // Each returned blob must be a GENUINE signature by the account AND wrap the
    // matching input at the matching index (rejects fabricated/reordered bytes).
    signed.forEach((b64, i) => {
      const blob = new Uint8Array(Buffer.from(b64, 'base64'));
      expect(blobIsSignedBy(blob, account.address)).toBe(true);
      expect(algosdk.decodeSignedTransaction(blob).txn.txID()).toBe(
        txns[i].txID()
      );
    });

    // Sequential: prompt+signed fire once PER transaction, in order.
    expect(fns.onLedgerPrompt).toHaveBeenCalledTimes(2);
    expect(fns.onLedgerPrompt).toHaveBeenNthCalledWith(1, {
      index: 1,
      total: 2,
    });
    expect(fns.onLedgerPrompt).toHaveBeenNthCalledWith(2, {
      index: 2,
      total: 2,
    });
    expect(fns.onLedgerSigned).toHaveBeenCalledTimes(2);
    expect(fns.onLedgerSigned).toHaveBeenNthCalledWith(1, {
      index: 1,
      total: 2,
    });
    expect(fns.onLedgerSigned).toHaveBeenNthCalledWith(2, {
      index: 2,
      total: 2,
    });
  });

  // DR-1 — THE REGRESSION TEST FOR THE ORIGINAL `apaa` BUG.
  //
  // This slot used to come back holding the RAW UNSIGNED wire bytes. The dApp
  // reassembled its group from the response array, found a bare `Transaction`
  // where a `SignedTxn` belongs, submitted it, and algod died on the first
  // Transaction-only key — `apaa` (ApplicationArgs). ARC-0001 says a declined
  // entry is `null`. Note the assertion is on the exact POSITIONAL value, not
  // on array length: a length-only assertion passes for both behaviours and
  // would not catch the regression.
  it('returns null (never the unsigned bytes) for a transaction whose sender is NOT our signer', async () => {
    const account = accountOf('batch-owner', AccountType.STANDARD);
    const foreign = makeAccount('batch-foreign').addr;
    const foreignTxn = paymentTxn(foreign, { amount: 5 });
    const wireTxn = unsignedB64(foreignTxn);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      walletConnectParams: {
        transactions: [{ txn: wireTxn }],
        reviewedSigners: [account.address],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];
    expect(signed).toHaveLength(1);
    expect(signed[0]).toBeNull();
    expect(signed[0]).not.toBe(wireTxn);
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // DR-13 — eligibility must not outrun the UI. The review screen names exactly
  // ONE account, so a `signers: [B]` entry whose sender is B is DECLINED when
  // the reviewed account is A. Previously `signers[0]` overrode the request's
  // account and B's key signed while the screen said "Sign with Account A".
  // TASK-259 widens this to true multi-account signing together with the
  // signer-list display; until then the honest answer is `null`.
  it('declines an entry whose sender is not the REVIEWED account, even when signers names it', async () => {
    const selected = accountOf('wc-selected', AccountType.STANDARD); // A (reviewed)
    const signerB = accountOf('wc-signer-b', AccountType.STANDARD); // B
    const txnFromB = paymentTxn(signerB.address, { amount: 7 });

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: selected,
      pin: '1234',
      walletConnectParams: {
        transactions: [
          { txn: unsignedB64(txnFromB), signers: [signerB.address] },
        ],
        reviewedSigners: [selected.address],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(true);
    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    // B's key was never touched.
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // FIXED (TASK-163): a rekeyed account's WalletConnect txn carrying `authAddr`
  // used to be returned UNSIGNED yet reported success. The handler used the
  // dApp-supplied `authAddr`/`signers` to select the signing key, then the guard
  // `txnSender !== signerAddress` tripped (a rekeyed account's sender A and
  // authority B differ by design), so it was never handed to SecureKeyManager.
  // The fix decides eligibility from the sender and always passes the SENDER to
  // SecureKeyManager, which resolves the authority (B) from on-chain state and
  // signs with it — identical to the already-working non-authAddr rekey path.
  // The dApp-supplied authAddr/signers are advisory and never select the key.
  it('signs a rekeyed WalletConnect txn (authAddr set) with the on-chain authority key', async () => {
    const authority = accountOf('wc-authority', AccountType.STANDARD); // B
    const account = accountOf('wc-rekeyed', AccountType.STANDARD); // A (sender)
    const rekeyed = account.address;
    // A is rekeyed to B on-chain (what SecureKeyManager would resolve).
    rekeyRegistry.set(rekeyed, authority.address);
    const txn = paymentTxn(rekeyed, { amount: 1 });

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn), authAddr: authority.address }],
        reviewedSigners: [rekeyed],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(true);
    // The SENDER (A) is routed through SecureKeyManager — NOT the dApp authAddr
    // (B). SecureKeyManager resolves A -> B from on-chain state and signs with B.
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][1]).toBe(rekeyed);
    // The produced blob is a real signature by the authority B.
    const blob = new Uint8Array(
      Buffer.from((result.signedTransactions as string[])[0], 'base64')
    );
    expect(blobIsSignedBy(blob, authority.address)).toBe(true);
  });

  // Codex diff-review P1: the same bug reachable via `signers: [authority]`.
  // Some dApps mark a rekeyed account's WC txn with signers = [authAddr] (the
  // ARC-0001 "these addresses must sign" hint = the authority). The old code
  // used signers[0] as the KEY, so the guard txnSender(A) !== signers[0](B)
  // skipped it unsigned. Eligibility now comes from the sender, and the key is
  // always the sender (authority resolved on-chain) — so this signs correctly.
  it('signs a rekeyed WalletConnect txn when signers lists the authority (standard path)', async () => {
    const authority = accountOf('wc-auth-signers', AccountType.STANDARD); // B
    const account = accountOf('wc-rekeyed-signers', AccountType.STANDARD); // A
    const rekeyed = account.address;
    rekeyRegistry.set(rekeyed, authority.address); // A -> B on-chain
    const txn = paymentTxn(rekeyed, { amount: 1 });

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [
          {
            txn: unsignedB64(txn),
            authAddr: authority.address,
            signers: [authority.address],
          },
        ],
        reviewedSigners: [rekeyed],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(true);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][1]).toBe(rekeyed); // sender, not B
    const blob = new Uint8Array(
      Buffer.from((result.signedTransactions as string[])[0], 'base64')
    );
    expect(blobIsSignedBy(blob, authority.address)).toBe(true);
  });

  it('signs a rekeyed WalletConnect txn when signers lists the authority (Ledger path)', async () => {
    const authority = accountOf('wc-auth-signers-l', AccountType.STANDARD); // B
    const account = accountOf('wc-rekeyed-signers-l', AccountType.LEDGER); // A
    const rekeyed = account.address;
    rekeyRegistry.set(rekeyed, authority.address); // A -> B on-chain
    const txn = paymentTxn(rekeyed, { amount: 1 });

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      walletConnectParams: {
        transactions: [
          {
            txn: unsignedB64(txn),
            authAddr: authority.address,
            signers: [authority.address],
          },
        ],
        reviewedSigners: [rekeyed],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(true);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][1]).toBe(rekeyed); // sender, not B
    const blob = new Uint8Array(
      Buffer.from((result.signedTransactions as string[])[0], 'base64')
    );
    expect(blobIsSignedBy(blob, authority.address)).toBe(true);
  });

  // DR-8 — REVERSED BEHAVIOUR. This used to assert that four arbitrary bytes
  // passed through unchanged, i.e. that the wallet would hand garbage back to a
  // dApp for it to submit. Classification now happens BEFORE pass-through:
  // only a genuine, validly-authorized signed transaction is echoed, and
  // undecodable bytes fail the whole request.
  it('REJECTS undecodable bytes instead of echoing them back (DR-8)', async () => {
    const account = accountOf('batch-logicsig', AccountType.STANDARD);
    // Bytes that are NOT a decodable unsigned transaction.
    const opaque = Buffer.from([0x01, 0x02, 0x03, 0x04]).toString('base64');

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      walletConnectParams: {
        transactions: [{ txn: opaque }],
        reviewedSigners: [account.address],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(
      /neither a valid unsigned transaction nor a valid signed transaction/i
    );
    expect(result.signedTransactions).toBeUndefined();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('passes through a GENUINELY pre-signed entry unchanged', async () => {
    const account = accountOf('batch-presigned-owner', AccountType.STANDARD);
    const other = accountOf('batch-presigned-other', AccountType.STANDARD);
    const mine = paymentTxn(account.address, { amount: 1 });
    // A real, fully-signed transaction by a third party (real Ed25519 bytes —
    // nothing fabricated), of the kind an atomic group legitimately carries.
    const preSignedBlob = realSign(
      paymentTxn(other.address, { amount: 2 }),
      other.address
    );
    const preSigned = Buffer.from(preSignedBlob).toString('base64');

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: preSigned }, { txn: unsignedB64(mine) }],
        reviewedSigners: [account.address],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];
    expect(signed).toHaveLength(2);
    // Slot 0 is echoed byte-for-byte; slot 1 is really signed by us.
    expect(signed[0]).toBe(preSigned);
    expect(
      blobIsSignedBy(
        new Uint8Array(Buffer.from(signed[1] as string, 'base64')),
        account.address
      )
    ).toBe(true);
    // Only OUR entry reached the key manager.
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
  });

  it('reports a Ledger signing failure via onLedgerRejected and clears the cache', async () => {
    const account = accountOf('batch-reject', AccountType.LEDGER);
    const txn = paymentTxn(account.address, { amount: 1 });
    const rejection = new Error('user rejected on device');
    mockSignTransaction.mockRejectedValueOnce(rejection);
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      {
        type: 'batch_transaction',
        account,
        walletConnectParams: {
          transactions: [{ txn: unsignedB64(txn) }],
          reviewedSigners: [account.address],
          sessionBinding: null,
        },
      },
      cb
    );

    expect(result.success).toBe(false);
    expect(fns.onLedgerRejected).toHaveBeenCalledTimes(1);
    const rejCtx = fns.onLedgerRejected.mock.calls[0][0];
    expect(rejCtx).toMatchObject({ index: 1, total: 1 });
    expect(rejCtx.error).toBeInstanceOf(Error);
    // Cache is cleared on the error path too.
    expect(mockClearCache).toHaveBeenCalled();
  });
});

// ===========================================================================
// WalletConnect batch — ARC-0001 response contract, session binding (DR-5 /
// DR-14), chain binding (DR-7), signers semantics (DR-2) and the DR-13 narrow
// eligibility rule. Every test in this block goes through a SESSION-BOUND
// request, i.e. the real dApp path.
// ===========================================================================

describe('signWalletConnectBatch — session + chain binding', () => {
  const VOI = NetworkId.VOI_MAINNET;
  const ALGO = NetworkId.ALGORAND_MAINNET;

  it('returns positional null for the foreign slots of a mixed-sender group', async () => {
    const mine = accountOf('bind-mine', AccountType.STANDARD);
    const theirs = accountOf('bind-theirs', AccountType.STANDARD);

    const txnA = payOn(VOI, mine.address, 1);
    const txnB = payOn(VOI, theirs.address, 2);
    const txnC = payOn(VOI, mine.address, 3);
    const wireB = unsignedB64(txnB);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: mine,
      pin: '1234',
      walletConnectParams: {
        transactions: [txnA, txnB, txnC].map((t) => ({ txn: unsignedB64(t) })),
        reviewedSigners: [mine.address],
        // BOTH accounts are session-approved; only the reviewed one may sign.
        sessionBinding: bindingFor(VOI, [mine.address, theirs.address]),
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];

    // Response length is invariant with the request...
    expect(signed).toHaveLength(3);
    // ...and the DECLINED slot holds exactly `null` — not the unsigned bytes,
    // which is the original apaa defect.
    expect(signed[1]).toBeNull();
    expect(signed[1]).not.toBe(wireB);

    // The two slots that ARE ours carry genuine signatures over the matching
    // transactions, still at the matching indexes.
    [0, 2].forEach((i) => {
      const blob = new Uint8Array(Buffer.from(signed[i] as string, 'base64'));
      expect(blobIsSignedBy(blob, mine.address)).toBe(true);
      expect(algosdk.decodeSignedTransaction(blob).txn.txID()).toBe(
        [txnA, txnB, txnC][i].txID()
      );
    });

    expect(mockSignTransaction).toHaveBeenCalledTimes(2);
  });

  it('never signs an entry marked `signers: []` (explicit do-not-sign)', async () => {
    const account = accountOf('bind-empty-signers', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn), signers: [] }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('signs when `signers` is undefined and the sender is the reviewed account', async () => {
    const account = accountOf('bind-no-signers', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    const blob = new Uint8Array(
      Buffer.from((result.signedTransactions as string[])[0], 'base64')
    );
    expect(blobIsSignedBy(blob, account.address)).toBe(true);
  });

  // Codex diff-review round 3 (P1): `signers` / `authAddr` are attacker-supplied
  // strings. Unvalidated, a pair of matching junk values would satisfy the
  // designation rule purely by matching each other.
  it.each([
    [
      'signers',
      { signers: ['not-an-address'] },
      /invalid address in "signers"/i,
    ],
    [
      'authAddr',
      { signers: ['not-an-address'], authAddr: 'not-an-address' },
      /invalid address in "signers"/i,
    ],
  ])(
    'rejects the request when %s carries an invalid address',
    async (_label, metadata, pattern) => {
      const account = accountOf(
        `bind-bad-meta-${_label}`,
        AccountType.STANDARD
      );
      const txn = payOn(VOI, account.address, 1);

      const result = await signer.signTransaction({
        type: 'batch_transaction',
        account,
        pin: '1234',
        walletConnectParams: {
          transactions: [{ txn: unsignedB64(txn), ...metadata }],
          reviewedSigners: [account.address],
          sessionBinding: bindingFor(VOI, [account.address]),
        },
      });

      expect(result.success).toBe(false);
      expect(result.error?.message).toMatch(pattern);
      expect(mockSignTransaction).not.toHaveBeenCalled();
    }
  );

  it('rejects the request when authAddr alone is an invalid address', async () => {
    const account = accountOf('bind-bad-authaddr', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn), authAddr: 'nope' }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/invalid "authAddr" address/i);
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // Codex diff-review round 3 (P1): this wallet has no multisig signing path.
  // Returning a single-key signature for an `msig` entry would hand the dApp
  // bytes that can never validate on chain; `null` is the honest answer.
  it('declines an entry that requests a multisig signature', async () => {
    const account = accountOf('bind-msig', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [
          {
            txn: unsignedB64(txn),
            msig: {
              subsig: [{ pk: 'AAAA' }, { pk: 'BBBB' }],
              thr: 2,
              v: 1,
            },
          },
        ],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('declines an entry whose `signers` list excludes the sender', async () => {
    const account = accountOf('bind-excluded', AccountType.STANDARD);
    const someoneElse = makeAccount('bind-excluded-other').addr;
    const txn = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn), signers: [someoneElse] }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // DR-5: a dApp used to be able to harvest a signature from ANY locally
  // controlled account simply by naming it. Eligibility is now anchored in what
  // the SESSION approved, and the wallet's own account list is never a
  // substitute for it.
  it('declines a locally-controlled sender the SESSION never approved', async () => {
    const account = accountOf('bind-unapproved', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        // Session approved a DIFFERENT account on this chain.
        sessionBinding: bindingFor(VOI, [makeAccount('bind-other').addr]),
      },
    });

    expect(result.success).toBe(true);
    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // DR-14: authorization is CHAIN-SCOPED. A session may approve address A on
  // Voi and not on Algorand; reducing the session to a bare address set would
  // let the Voi approval authorize an Algorand transaction from A.
  it('declines a sender approved on a DIFFERENT chain than the request', async () => {
    const account = accountOf('bind-wrong-chain', AccountType.STANDARD);
    const txn = payOn(ALGO, account.address, 1);

    // Request is on Algorand; the approved CAIP account is the Voi one, so a
    // bare-address comparison would wrongly authorize it.
    const binding = bindingFor(ALGO, []);
    binding.approvedAccounts = [`${chainIdOf(VOI)}:${account.address}`];
    liveApprovedAccounts = [...binding.approvedAccounts];

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: binding,
      },
    });

    expect(result.success).toBe(true);
    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('rejects the whole request when the session approved nothing on this chain', async () => {
    const account = accountOf('bind-empty-session', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, []),
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/no longer approves an account/i);
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // DR-5 (Codex diff-review, round 1): the binding is snapshotted when the
  // request screen loads, but the user then reviews and authenticates. If the
  // session is disconnected/expires in that window, the snapshot alone would
  // still authorize a signature the dApp no longer holds authorization for.
  it('rejects when the session was disconnected between review and signing', async () => {
    const account = accountOf('bind-stale-session', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);
    const binding = bindingFor(VOI, [account.address]);

    // The live session is gone by the time signing starts.
    liveApprovedAccounts = [];

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: binding,
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/no longer approves an account/i);
    expect(mockSignTransaction).not.toHaveBeenCalled();
    // It re-checked the LIVE session for this exact topic + chain.
    expect(mockGetApprovedAccountsForChain).toHaveBeenCalledWith(
      binding.topic,
      binding.chainId
    );
  });

  it('declines a sender the session dropped after the review started', async () => {
    const mine = accountOf('bind-stale-mine', AccountType.STANDARD);
    const other = accountOf('bind-stale-other', AccountType.STANDARD);
    const binding = bindingFor(VOI, [mine.address, other.address]);

    // `session_update` removed OUR account; the other one survives, so the
    // request is not rejected outright — but our entry must not be signed.
    liveApprovedAccounts = [`${chainIdOf(VOI)}:${other.address}`];

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: mine,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(payOn(VOI, mine.address, 1)) }],
        reviewedSigners: [mine.address],
        sessionBinding: binding,
      },
    });

    expect(result.success).toBe(true);
    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // Codex diff-review round 1 (medium): the pre-decoded cache is a display-side
  // optimization. Trusting it on index alignment alone would let a caller show
  // one transaction and have a DIFFERENT one signed. The signer only uses a
  // cached entry when it re-encodes to exactly the wire bytes.
  it('ignores a decoded cache that does not match the wire bytes', async () => {
    const account = accountOf('bind-cache-swap', AccountType.STANDARD);
    const shown = payOn(VOI, account.address, 1);
    const swapped = payOn(VOI, account.address, 999_999);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(shown) }],
        reviewedSigners: [account.address],
        // Same length, but a completely different transaction.
        decodedTransactions: [swapped],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    const blob = new Uint8Array(
      Buffer.from((result.signedTransactions as string[])[0], 'base64')
    );
    // The signature covers the transaction the WIRE bytes carried, not the
    // cached substitute.
    expect(algosdk.decodeSignedTransaction(blob).txn.txID()).toBe(shown.txID());
    expect(algosdk.decodeSignedTransaction(blob).txn.txID()).not.toBe(
      swapped.txID()
    );
    expect(mockSignTransaction.mock.calls[0][0].txID()).toBe(shown.txID());
  });

  it('uses a decoded cache that DOES match the wire bytes', async () => {
    const account = accountOf('bind-cache-ok', AccountType.STANDARD);
    const txn = payOn(VOI, account.address, 1);
    const wire = unsignedB64(txn);
    const cached = algosdk.decodeUnsignedTransaction(
      new Uint8Array(Buffer.from(wire, 'base64'))
    );

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: wire }],
        reviewedSigners: [account.address],
        decodedTransactions: [cached],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][0]).toBe(cached);
  });

  // DR-7 (TASK-251). A single mismatched entry fails the WHOLE batch: a
  // partially-signed group returned to a dApp is its own failure mode.
  it('fails the WHOLE batch on a genesis mismatch and never calls the signer', async () => {
    const account = accountOf('bind-genesis-mismatch', AccountType.STANDARD);
    const good = payOn(VOI, account.address, 1);
    const wrongChain = payOn(ALGO, account.address, 2);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [good, wrongChain].map((t) => ({ txn: unsignedB64(t) })),
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/mixed or invalid network batch/i);
    // The decisive assertion: NO key was used for ANY entry, not even the
    // well-formed first one.
    expect(mockSignTransaction).not.toHaveBeenCalled();
    expect(result.signedTransactions).toBeUndefined();
  });

  it('rejects a transaction carrying no recognized network identity', async () => {
    const account = accountOf('bind-no-genesis', AccountType.STANDARD);
    // The shared fixture's genesis hash is all-zero, which algosdk omits from
    // the encoding entirely — the decoded txn belongs to no known chain.
    const txn = paymentTxn(account.address, { amount: 1 });

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(
      /no recognized network identity|mixed or invalid network batch/i
    );
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('rejects a transaction whose genesisID contradicts its chain', async () => {
    const account = accountOf('bind-genesis-id', AccountType.STANDARD);
    const params = paramsFor(VOI);
    const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: account.address,
      receiver: account.address,
      amount: 1,
      suggestedParams: { ...params, genesisID: 'not-voimain-v1.0' },
    });

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/genesis id/i);
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  // DR-7: the resolved NetworkId must reach SecureKeyManager, which otherwise
  // defaults to the ACTIVE network — so a Voi-active app reviewing an Algorand
  // rekeyed account would resolve the wrong signing authority.
  it('threads the resolved NetworkId into SecureKeyManager.signTransaction', async () => {
    const account = accountOf('bind-network-thread', AccountType.STANDARD);
    const txn = payOn(ALGO, account.address, 1);

    await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(ALGO, [account.address]),
      },
    });

    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][3]).toBe(ALGO);
  });

  // DR-16: `decodeSignedTransaction` only proves a msgpack wrapper parsed. A
  // wrapper with a corrupted signature would still have "passed through" as an
  // invalid SignedTxn for the dApp to submit.
  it('rejects a pre-signed blob whose signature does not verify (DR-16)', async () => {
    const account = accountOf('bind-badsig-owner', AccountType.STANDARD);
    const other = accountOf('bind-badsig-other', AccountType.STANDARD);
    const blob = realSign(payOn(VOI, other.address, 2), other.address);
    // Corrupt one byte of the signature (the txn itself is untouched, so it
    // still decodes cleanly as a SignedTransaction).
    const decoded = algosdk.decodeSignedTransaction(blob);
    const tampered = new algosdk.SignedTransaction({
      txn: decoded.txn,
      sig: Uint8Array.from(decoded.sig!, (b, i) => (i === 0 ? b ^ 0xff : b)),
    });
    const tamperedB64 = Buffer.from(algosdk.encodeMsgpack(tampered)).toString(
      'base64'
    );

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: tamperedB64 }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/signature does not verify/i);
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  describe('pre-signed by a small-order key', () => {
    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

    /** Send `preSigned` next to an unsigned transaction of the wallet's own. */
    async function signBesideOwn(preSigned: string) {
      const account = accountOf('bind-smallorder-owner', AccountType.STANDARD);
      return signer.signTransaction({
        type: 'batch_transaction',
        account,
        pin: '1234',
        walletConnectParams: {
          transactions: [
            { txn: preSigned },
            { txn: unsignedB64(payOn(VOI, account.address, 1)) },
          ],
          reviewedSigners: [account.address],
          sessionBinding: bindingFor(VOI, [account.address]),
        },
      });
    }

    async function expectRefused(preSigned: string) {
      const result = await signBesideOwn(preSigned);
      expect(result.success).toBe(false);
      expect(result.error?.message).toMatch(
        /claims to be pre-signed but its signature does not verify/i
      );
      expect(result.signedTransactions).toBeUndefined();
      expect(mockSignTransaction).not.toHaveBeenCalled();
    }

    /** A 1-of-2 multisig of the small-order key and a real one. */
    const realMember = makeAccount('bind-smallorder-member');
    const msigAddr = algosdk
      .multisigAddress({
        version: 1,
        threshold: 1,
        addrs: [SMALL_ORDER_ADDR, realMember.addr],
      })
      .toString();
    const msigSignedBy = (signatures: {
      smallOrder?: Uint8Array;
      real?: Uint8Array;
    }): algosdk.EncodedMultisig => ({
      v: 1,
      thr: 1,
      subsig: [
        {
          pk: SMALL_ORDER_KEY,
          ...(signatures.smallOrder ? { s: signatures.smallOrder } : {}),
        },
        {
          pk: realMember.pk,
          ...(signatures.real ? { s: signatures.real } : {}),
        },
      ],
    });

    /** A program that pushes `n`, so each `n` is a different signed message. */
    const programFor = (n: number) =>
      new Uint8Array([0x01, 0x20, 0x01, n, 0x22]);
    const ascii = (text: string) => new Uint8Array(Buffer.from(text, 'ascii'));
    const concat = (...parts: Uint8Array[]) =>
      new Uint8Array(Buffer.concat(parts));

    it('refuses a forged single signature', async () => {
      const txnFor = (n: number) => payOn(VOI, SMALL_ORDER_ADDR, n + 1);
      const { n, signature } = forgeSignature((i) => txnFor(i).bytesToSign());
      const blob = txnFor(n).attachSignature(SMALL_ORDER_ADDR, signature);

      const decoded = algosdk.decodeSignedTransaction(blob);
      expect(
        nacl.sign.detached.verify(
          decoded.txn.bytesToSign(),
          decoded.sig!,
          SMALL_ORDER_KEY
        )
      ).toBe(true);

      await expectRefused(b64(blob));
    });

    it('refuses a multisig whose only signer is a small-order member', async () => {
      const txnFor = (n: number) => payOn(VOI, msigAddr, n + 1);
      const { n, signature } = forgeSignature((i) => txnFor(i).bytesToSign());
      const blob = algosdk.encodeMsgpack(
        new algosdk.SignedTransaction({
          txn: txnFor(n),
          msig: msigSignedBy({ smallOrder: signature }),
        })
      );

      const decoded = algosdk.decodeSignedTransaction(blob);
      const message = decoded.txn.bytesToSign();
      expect(
        nacl.sign.detached.verify(
          message,
          decoded.msig!.subsig[0].s!,
          SMALL_ORDER_KEY
        )
      ).toBe(true);
      expect(
        algosdk.verifyMultisig(
          message,
          decoded.msig!,
          algosdk.decodeAddress(msigAddr).publicKey
        )
      ).toBe(true);

      await expectRefused(b64(blob));
    });

    it('refuses a logic-sig delegated by a small-order account', async () => {
      const messageFor = (n: number) => concat(ascii('Program'), programFor(n));
      const { n, signature } = forgeSignature(messageFor);
      const lsig = new algosdk.LogicSig(programFor(n));
      lsig.sig = signature;
      const blob = algosdk.encodeMsgpack(
        new algosdk.SignedTransaction({
          txn: payOn(VOI, SMALL_ORDER_ADDR, 1),
          lsig,
        })
      );

      const decoded = algosdk.decodeSignedTransaction(blob);
      expect(
        nacl.sign.detached.verify(
          messageFor(n),
          decoded.lsig!.sig!,
          SMALL_ORDER_KEY
        )
      ).toBe(true);
      expect(decoded.lsig!.verify(SMALL_ORDER_KEY)).toBe(true);

      await expectRefused(b64(blob));
    });

    it.each([
      ['msig', ascii('Program')],
      [
        'lmsig',
        concat(ascii('MsigProgram'), algosdk.decodeAddress(msigAddr).publicKey),
      ],
    ] as ['msig' | 'lmsig', Uint8Array][])(
      'refuses a logic-sig delegated by a multisig (%s) whose only signer is a small-order member',
      async (form, prefix) => {
        const messageFor = (n: number) => concat(prefix, programFor(n));
        const { n, signature } = forgeSignature(messageFor);
        const lsig = new algosdk.LogicSig(programFor(n));
        lsig[form] = msigSignedBy({ smallOrder: signature });
        const blob = algosdk.encodeMsgpack(
          new algosdk.SignedTransaction({ txn: payOn(VOI, msigAddr, 1), lsig })
        );

        const decoded = algosdk.decodeSignedTransaction(blob);
        expect(
          nacl.sign.detached.verify(
            messageFor(n),
            decoded.lsig![form]!.subsig[0].s!,
            SMALL_ORDER_KEY
          )
        ).toBe(true);
        expect(
          decoded.lsig!.verify(algosdk.decodeAddress(msigAddr).publicKey)
        ).toBe(true);

        await expectRefused(b64(blob));
      }
    );

    it('accepts a multisig whose small-order member did not sign', async () => {
      const txn = payOn(VOI, msigAddr, 1);
      const preSigned = b64(
        algosdk.encodeMsgpack(
          new algosdk.SignedTransaction({
            txn,
            msig: msigSignedBy({
              real: nacl.sign.detached(txn.bytesToSign(), realMember.sk),
            }),
          })
        )
      );

      const result = await signBesideOwn(preSigned);

      expect(result.success).toBe(true);
      const signed = result.signedTransactions as (string | null)[];
      expect(signed).toHaveLength(2);
      expect(signed[0]).toBe(preSigned);
      expect(signed[1]).not.toBeNull();
      expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    });
  });

  it('accepts a genuinely pre-signed group member on the session-bound path', async () => {
    const account = accountOf('bind-presigned-owner', AccountType.STANDARD);
    const other = accountOf('bind-presigned-other', AccountType.STANDARD);
    const preSigned = Buffer.from(
      realSign(payOn(VOI, other.address, 2), other.address)
    ).toString('base64');
    const mine = payOn(VOI, account.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: preSigned }, { txn: unsignedB64(mine) }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];
    expect(signed).toHaveLength(2);
    expect(signed[0]).toBe(preSigned);
    expect(signed[1]).not.toBeNull();
  });

  it('preserves response length and positions on a Ledger (sequential) batch', async () => {
    const account = accountOf('bind-ledger', AccountType.LEDGER);
    const foreign = makeAccount('bind-ledger-foreign').addr;
    const txns = [
      payOn(VOI, account.address, 1),
      payOn(VOI, foreign, 2),
      payOn(VOI, account.address, 3),
    ];

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      walletConnectParams: {
        transactions: txns.map((t) => ({ txn: unsignedB64(t) })),
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(VOI, [account.address]),
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];
    expect(signed).toHaveLength(3);
    expect(signed[1]).toBeNull();
    expect(signed[0]).not.toBeNull();
    expect(signed[2]).not.toBeNull();
    expect(mockSignTransaction).toHaveBeenCalledTimes(2);
  });
});

// ===========================================================================
// WalletConnect v1 boundary — DR-11 chain mapping, DR-12 null threading
// ===========================================================================

describe('WalletConnect v1 boundary', () => {
  it('maps the Algorand mainnet v1 chain ids and rejects everything else (DR-11)', () => {
    expect(resolveV1Chain(416001)).toEqual({
      chainId: chainIdFor(NETWORK_CONFIGURATIONS[NetworkId.ALGORAND_MAINNET]),
      networkId: NetworkId.ALGORAND_MAINNET,
    });
    expect(resolveV1Chain(4160)).toEqual({
      chainId: chainIdFor(NETWORK_CONFIGURATIONS[NetworkId.ALGORAND_MAINNET]),
      networkId: NetworkId.ALGORAND_MAINNET,
    });

    // Ambiguous / unsupported v1 chains resolve to nothing and must be
    // rejected. `416001` is NOT allowed to silently mean Voi, which is the
    // accepted v1-Voi session break.
    expect(resolveV1Chain(416002)).toBeNull(); // Algorand testnet
    expect(resolveV1Chain(416003)).toBeNull(); // Algorand betanet
    expect(resolveV1Chain(0)).toBeNull();
    expect(resolveV1Chain(undefined)).toBeNull();
    expect(resolveV1Chain(null)).toBeNull();
  });

  // DR-12: the v1 response path is the one place a null could be silently
  // filtered or stringified. It must survive encoding positionally.
  it('carries a positional null through the v1 sign-txn response (DR-12)', () => {
    const response = createSignTxnResponse(42, ['AAA', null, 'CCC']);

    expect(response.result).toEqual(['AAA', null, 'CCC']);

    // The wire form is JSON, which is where a filtered/stringified null would
    // show up. Round-trip it the way the v1 encryptResponse path does.
    const roundTripped = JSON.parse(JSON.stringify(response));
    expect(roundTripped.result).toHaveLength(3);
    expect(roundTripped.result[1]).toBeNull();
    expect(roundTripped.result[1]).not.toBe('null');
    expect(roundTripped.result[0]).toBe('AAA');
    expect(roundTripped.result[2]).toBe('CCC');
  });
});

// ===========================================================================
// Routing: keyreg — builds a real txn, signs it, submits it
// ===========================================================================

describe('signTransaction — keyreg routing', () => {
  it('builds + signs an online keyreg with a REAL signature and submits it', async () => {
    const account = accountOf('keyreg-on', AccountType.STANDARD);
    let submittedBlob: Uint8Array | undefined;
    const sendRaw = jest.fn(async (blob: Uint8Array) => {
      submittedBlob = blob;
      return { txId: 'TXID_KEYREG', confirmed: true };
    });
    mockGetInstance.mockReturnValue({
      getSuggestedParams: jest.fn().mockResolvedValue({
        fee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: 'voi-test-v1',
        genesisHash: new Uint8Array(32),
        flatFee: true,
        minFee: 1000,
      }),
      submitTransaction: sendRaw,
    });
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      {
        type: 'keyreg',
        account,
        pin: '1234',
        keyregParams: {
          address: account.address,
          voteKey: new Uint8Array(32).fill(1),
          selectionKey: new Uint8Array(32).fill(2),
          stateProofKey: new Uint8Array(64).fill(3),
          voteFirst: 1,
          voteLast: 1000,
          voteKeyDilution: 100,
        },
      },
      cb
    );

    expect(result).toEqual({ success: true, transactionId: 'TXID_KEYREG' });
    expect(sendRaw).toHaveBeenCalledTimes(1);
    expect(fns.onNetworkConfirmed).toHaveBeenCalledWith('TXID_KEYREG');

    // The submitted blob is a REAL keyreg signature by the account.
    expect(submittedBlob).toBeDefined();
    expect(blobIsSignedBy(submittedBlob!, account.address)).toBe(true);
    const decoded = algosdk.decodeSignedTransaction(submittedBlob!);
    expect(decoded.txn.type).toBe('keyreg');
    // The keys the request carried are the keys on the chain txn: a keyless
    // regression (which algosdk would encode as an offline keyreg) fails here.
    const keyreg = decoded.txn.keyreg!;
    expect(keyreg.nonParticipation).toBe(false);
    expect(keyreg.voteKey).toEqual(new Uint8Array(32).fill(1));
    expect(keyreg.selectionKey).toEqual(new Uint8Array(32).fill(2));
    expect(keyreg.stateProofKey).toEqual(new Uint8Array(64).fill(3));
    expect(keyreg.voteFirst).toBe(BigInt(1));
    expect(keyreg.voteLast).toBe(BigInt(1000));
    expect(keyreg.voteKeyDilution).toBe(BigInt(100));
  });

  it('refuses an online keyreg without a state proof key', async () => {
    const account = accountOf('keyreg-on-no-sprf', AccountType.STANDARD);
    const sendRaw = offlineKeyregNetwork();

    const result = await signer.signTransaction({
      type: 'keyreg',
      account,
      keyregParams: {
        address: account.address,
        voteKey: new Uint8Array(32).fill(1),
        selectionKey: new Uint8Array(32).fill(2),
        voteFirst: 1,
        voteLast: 1000,
        voteKeyDilution: 100,
      },
    });

    expect(result.success).toBe(false);
    expect(mockSignTransaction).not.toHaveBeenCalled();
    expect(sendRaw).not.toHaveBeenCalled();
  });

  // TASK-439: an offline keyreg is "no participation fields at all". It must
  // never carry nonpart=true, which on Algorand/Voi permanently bars the
  // account from going online again.
  const offlineKeyregNetwork = () => {
    const sendRaw = jest.fn(async (_blob: Uint8Array) => ({
      txId: 'TXID_KEYREG_OFF',
      confirmed: true,
    }));
    mockGetInstance.mockReturnValue({
      getSuggestedParams: jest.fn().mockResolvedValue({
        fee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: 'voi-test-v1',
        genesisHash: new Uint8Array(32),
        flatFee: true,
        minFee: 1000,
      }),
      submitTransaction: sendRaw,
    });
    return sendRaw;
  };
  const expectOfflineKeyreg = (blob: Uint8Array, address: string) => {
    expect(blobIsSignedBy(blob, address)).toBe(true);
    const { txn } = algosdk.decodeSignedTransaction(blob);
    expect(txn.type).toBe('keyreg');
    expect(txn.keyreg?.nonParticipation).toBe(false);
    expect(txn.keyreg?.voteKey).toBeUndefined();
    expect(txn.keyreg?.selectionKey).toBeUndefined();
    expect(txn.keyreg?.stateProofKey).toBeUndefined();
    expect(txn.keyreg?.voteFirst).toBeUndefined();
    expect(txn.keyreg?.voteLast).toBeUndefined();
    expect(txn.keyreg?.voteKeyDilution).toBeUndefined();
    // The wire form has no nonpart key at all (msgpack omits false).
    expect(Buffer.from(algosdk.encodeMsgpack(txn)).includes('nonpart')).toBe(
      false
    );
  };

  it('refuses a WalletConnect batch carrying a dApp-built nonpart=true keyreg, before signing anything', async () => {
    const account = accountOf('wc-nonpart', AccountType.STANDARD);
    const permanentOffline =
      algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
        sender: account.address,
        suggestedParams: SUGGESTED_PARAMS,
        nonParticipation: true,
      });

    const result = await signer.signTransaction({
      type: 'walletconnect_batch',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [
          { txn: unsignedB64(paymentTxn(account.address, { amount: 1 })) },
          { txn: unsignedB64(permanentOffline) },
        ],
        reviewedSigners: [account.address],
        sessionBinding: null,
      },
    });

    expect(result.success).toBe(false);
    expect(String(result.error)).toMatch(/permanently/);
    // Preflight refuses the whole batch: not even the payment is signed.
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('builds an offline keyreg with no keys and no nonParticipation flag', async () => {
    const account = accountOf('keyreg-off', AccountType.STANDARD);
    const sendRaw = offlineKeyregNetwork();

    const result = await signer.signTransaction({
      type: 'keyreg',
      account,
      keyregParams: { address: account.address, goOffline: true },
    });

    expect(result.success).toBe(true);
    expect(sendRaw).toHaveBeenCalledTimes(1);
    expectOfflineKeyreg(sendRaw.mock.calls[0][0], account.address);
  });

  it('drops participation keys carried on an offline request', async () => {
    const account = accountOf('keyreg-off-keys', AccountType.STANDARD);
    const sendRaw = offlineKeyregNetwork();

    const result = await signer.signTransaction({
      type: 'keyreg',
      account,
      keyregParams: {
        address: account.address,
        goOffline: true,
        voteKey: new Uint8Array(32).fill(1),
        selectionKey: new Uint8Array(32).fill(2),
        stateProofKey: new Uint8Array(64).fill(3),
        voteFirst: 1,
        voteLast: 1000,
        voteKeyDilution: 100,
      },
    });

    expect(result.success).toBe(true);
    expectOfflineKeyreg(sendRaw.mock.calls[0][0], account.address);
  });

  it('never submits nonpart=true, even for a legacy nonParticipation request (negative control)', async () => {
    const account = accountOf('keyreg-legacy-nonpart', AccountType.STANDARD);
    const sendRaw = offlineKeyregNetwork();

    // The pre-TASK-439 request shape. Before the fix this built and submitted
    // nonpart=true; now it is neither offline (no goOffline) nor online (no
    // keys), so it is refused before anything is signed or submitted.
    const result = await signer.signTransaction({
      type: 'keyreg',
      account,
      keyregParams: {
        address: account.address,
        nonParticipation: true,
      },
    } as unknown as UnifiedTransactionRequest);

    expect(result.success).toBe(false);
    expect(sendRaw).not.toHaveBeenCalled();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('propagates a submit failure on the keyreg path', async () => {
    const account = accountOf('keyreg-fail', AccountType.STANDARD);
    const boom = new Error('algod rejected');
    mockGetInstance.mockReturnValue({
      getSuggestedParams: jest.fn().mockResolvedValue({
        fee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: 'voi-test-v1',
        genesisHash: new Uint8Array(32),
        flatFee: true,
        minFee: 1000,
      }),
      submitTransaction: jest.fn().mockRejectedValue(boom),
    });

    const result = await signer.signTransaction({
      type: 'keyreg',
      account,
      keyregParams: { address: account.address, goOffline: true },
    });

    expect(result).toEqual({ success: false, error: boom });
  });

  it('reports submitted-but-unconfirmed as "may still be committed", not a plain failure', async () => {
    const account = accountOf('keyreg-confirm-fail', AccountType.STANDARD);
    const sendRaw = jest
      .fn()
      .mockResolvedValue({ txId: 'TXID_KEYREG_PENDING', confirmed: false });
    mockGetInstance.mockReturnValue({
      getSuggestedParams: jest.fn().mockResolvedValue({
        fee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: 'voi-test-v1',
        genesisHash: new Uint8Array(32),
        flatFee: true,
        minFee: 1000,
      }),
      submitTransaction: sendRaw,
    });
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      {
        type: 'keyreg',
        account,
        keyregParams: { address: account.address, goOffline: true },
      },
      cb
    );

    // Submitted (onNetworkSubmit fired) but not confirmed -> failResult whose
    // error says it may still land (rendering it as pending is audit #12).
    expect(sendRaw).toHaveBeenCalledTimes(1);
    expect(fns.onNetworkSubmit).toHaveBeenCalledTimes(1);
    expect(fns.onNetworkConfirmed).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(
      /TXID_KEYREG_PENDING is not confirmed yet and may still be committed/
    );
    expect(result.error).toBeInstanceOf(
      require('@/types/network').TransactionPendingError
    );
    expect(fns.onError).toHaveBeenCalledWith(result.error);
  });

  it('propagates a signer rejection BEFORE any submit/confirm', async () => {
    const account = accountOf('keyreg-signer-reject', AccountType.STANDARD);
    const boom = new Error('device rejected keyreg');
    const algod = makeAlgod();
    mockGetInstance.mockReturnValue(algod);
    mockSignTransaction.mockRejectedValueOnce(boom);
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      {
        type: 'keyreg',
        account,
        keyregParams: { address: account.address, goOffline: true },
      },
      cb
    );

    expect(result).toEqual({ success: false, error: boom });
    // Signing failed, so nothing is ever submitted or confirmed.
    expect(algod.submitTransaction).not.toHaveBeenCalled();
    expect(fns.onNetworkSubmit).not.toHaveBeenCalled();
    expect(fns.onNetworkConfirmed).not.toHaveBeenCalled();
    // keyreg routes signer failures through the generic catch -> onError; unlike
    // the batch path it does NOT emit onLedgerRejected.
    expect(fns.onError).toHaveBeenCalledWith(boom);
    expect(fns.onLedgerRejected).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Routing: appl (application call)
// ===========================================================================

describe('signTransaction — appl routing', () => {
  it('builds + signs an app-call with a REAL signature and submits it', async () => {
    const account = accountOf('appl', AccountType.STANDARD);
    let submittedBlob: Uint8Array | undefined;
    const sendRaw = jest.fn(async (blob: Uint8Array) => {
      submittedBlob = blob;
      return { txId: 'TXID_APPL', confirmed: true };
    });
    mockGetInstance.mockReturnValue({
      getSuggestedParams: jest.fn().mockResolvedValue({
        fee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: 'voi-test-v1',
        genesisHash: new Uint8Array(32),
        flatFee: true,
        minFee: 1000,
      }),
      submitTransaction: sendRaw,
    });

    const result = await signer.signTransaction({
      type: 'appl',
      account,
      pin: '1234',
      applParams: {
        senderAddress: account.address,
        appId: 67890,
        appArgs: [new Uint8Array([1, 2, 3])],
      },
    });

    expect(result).toEqual({ success: true, transactionId: 'TXID_APPL' });
    expect(blobIsSignedBy(submittedBlob!, account.address)).toBe(true);
    const decoded = algosdk.decodeSignedTransaction(submittedBlob!);
    expect(decoded.txn.type).toBe('appl');
  });

  it('fails an app-call missing its appId (validation)', async () => {
    const account = accountOf('appl-noid', AccountType.STANDARD);

    const result = await signer.signTransaction({
      type: 'appl',
      account,
      applParams: {
        senderAddress: account.address,
        appId: 0,
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/application id required/i);
  });

  it('propagates a submit failure and routes it to onError (NOT onNetworkError)', async () => {
    const account = accountOf('appl-fail', AccountType.STANDARD);
    const boom = new Error('appl submit rejected');
    mockGetInstance.mockReturnValue({
      getSuggestedParams: jest.fn().mockResolvedValue({
        fee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: 'voi-test-v1',
        genesisHash: new Uint8Array(32),
        flatFee: true,
        minFee: 1000,
      }),
      submitTransaction: jest.fn().mockRejectedValue(boom),
    });
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      {
        type: 'appl',
        account,
        applParams: { senderAddress: account.address, appId: 67890 },
      },
      cb
    );

    expect(result).toEqual({ success: false, error: boom });
    // The unified contract funnels ALL failures through the single top-level
    // catch -> onError + onComplete(failResult). The phase-specific
    // onNetworkError / onAuthError hooks are declared but never invoked here.
    expect(fns.onError).toHaveBeenCalledWith(boom);
    expect(fns.onComplete).toHaveBeenCalledWith({
      success: false,
      error: boom,
    });
    expect(fns.onNetworkError).not.toHaveBeenCalled();
    expect(fns.onAuthError).not.toHaveBeenCalled();
  });

  it('propagates a signer rejection BEFORE any submit/confirm', async () => {
    const account = accountOf('appl-signer-reject', AccountType.STANDARD);
    const boom = new Error('device rejected appl');
    const algod = makeAlgod();
    mockGetInstance.mockReturnValue(algod);
    mockSignTransaction.mockRejectedValueOnce(boom);
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      {
        type: 'appl',
        account,
        applParams: { senderAddress: account.address, appId: 67890 },
      },
      cb
    );

    expect(result).toEqual({ success: false, error: boom });
    expect(algod.submitTransaction).not.toHaveBeenCalled();
    expect(fns.onNetworkSubmit).not.toHaveBeenCalled();
    expect(fns.onNetworkConfirmed).not.toHaveBeenCalled();
    expect(fns.onError).toHaveBeenCalledWith(boom);
    expect(fns.onLedgerRejected).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Account-type routing guards (local vs remote-signer vs watch)
// ===========================================================================

describe('signTransaction — account-type routing guards', () => {
  it('rejects a REMOTE_SIGNER account with RemoteSignerRequiredError', async () => {
    const account = accountOf('remote', AccountType.REMOTE_SIGNER);
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      {
        type: 'voi_transfer',
        account,
        transferParams: { toAddress: 'x', amount: 1 } as never,
      },
      cb
    );

    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(RemoteSignerRequiredError);
    expect(result.error?.message).toMatch(/remote signing via qr/i);
    // Never reached the local sender.
    expect(mockTxService.sendTransaction).not.toHaveBeenCalled();
    expect(fns.onError).toHaveBeenCalledWith(result.error);
  });

  it('rejects a WATCH account (cannot sign)', async () => {
    const account = accountOf('watch', AccountType.WATCH);

    const result = await signer.signTransaction({
      type: 'voi_transfer',
      account,
      transferParams: { toAddress: 'x', amount: 1 } as never,
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/watch-only accounts/i);
    expect(mockTxService.sendTransaction).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// TASK-425: a persisted WATCH account signs when chain state says it can
// ===========================================================================

describe('signTransaction — WATCH accounts follow the signing route (TASK-425)', () => {
  // Stands in for the account's own address in the table below.
  const SELF = '__SELF__';

  const transferParams = (networkId?: string) =>
    ({ toAddress: 'x', amount: 1, networkId }) as never;

  it('signs a WATCH account rekeyed on chain to a key we hold', async () => {
    const account = accountOf('watch-rekeyed', AccountType.WATCH);
    mockResolveSigningRoute.mockResolvedValueOnce({
      kind: 'software',
      signingAddress: 'AUTH_WE_HOLD',
      rekeyedTo: 'AUTH_WE_HOLD',
    });

    const result = await signer.signTransaction({
      type: 'voi_transfer',
      account,
      pin: '1234',
      transferParams: transferParams('voi-mainnet'),
    });

    expect(result.success).toBe(true);
    expect(mockResolveSigningRoute).toHaveBeenCalledWith(
      account.address,
      'voi-mainnet'
    );
    // The sender stays the WATCH address; key choice is the signer's route.
    expect(mockTxService.sendTransaction.mock.calls[0][1]).toBe(account);
  });

  it('refuses a WATCH account whose auth key we do not hold, with the route reason', async () => {
    const account = accountOf('watch-foreign', AccountType.WATCH);
    mockResolveSigningRoute.mockResolvedValueOnce({
      kind: 'unavailable',
      reason:
        'Cannot sign transactions for this rekeyed account - signing key not available',
    });

    const result = await signer.signTransaction({
      type: 'voi_transfer',
      account,
      transferParams: transferParams(),
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/signing key not available/i);
    expect(mockTxService.sendTransaction).not.toHaveBeenCalled();
  });

  it('refuses when the route lookup itself fails', async () => {
    const account = accountOf('watch-offline', AccountType.WATCH);
    mockResolveSigningRoute.mockRejectedValueOnce(new Error('network down'));

    const result = await signer.signTransaction({
      type: 'voi_transfer',
      account,
      transferParams: transferParams(),
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toBe('network down');
    expect(mockTxService.sendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    [
      'rekey',
      {
        type: 'rekey',
        networkId: 'algorand-mainnet',
        rekeyParams: {
          fromAddress: 'x',
          rekeyToAddress: 'y',
          networkId: 'voi-testnet',
        },
      },
      'voi-testnet',
    ],
    [
      'rekey falls back to the request network',
      {
        type: 'rekey',
        networkId: 'algorand-mainnet',
        rekeyParams: { fromAddress: 'x', rekeyToAddress: 'y' },
      },
      'algorand-mainnet',
    ],
    [
      'batch uses the session binding',
      {
        type: 'walletconnect_batch',
        networkId: 'algorand-mainnet',
        walletConnectParams: {
          transactions: [],
          sessionBinding: { networkId: 'voi-mainnet' },
        },
      },
      'voi-mainnet',
    ],
    [
      'keyreg',
      {
        type: 'keyreg',
        networkId: 'algorand-mainnet',
        keyregParams: { address: SELF, networkId: 'voi-testnet' },
      },
      'voi-testnet',
    ],
    [
      'appl',
      {
        type: 'appl',
        networkId: 'algorand-mainnet',
        applParams: { senderAddress: SELF, appId: 1, networkId: 'voi-testnet' },
      },
      'voi-testnet',
    ],
  ])(
    'asks the route for the network the %s path signs on',
    async (_name, request, expectedNetwork) => {
      const account = accountOf(`watch-${_name}`, AccountType.WATCH);
      await signer.signTransaction(
        JSON.parse(
          JSON.stringify({ ...(request as object), account }).replaceAll(
            SELF,
            account.address
          )
        ) as UnifiedTransactionRequest
      );
      expect(mockResolveSigningRoute).toHaveBeenCalledWith(
        account.address,
        expectedNetwork
      );
    }
  );

  it.each([
    [
      'keyreg',
      (address: string) => ({
        type: 'keyreg' as const,
        keyregParams: {
          address,
          goOffline: true,
          networkId: 'voi-testnet' as never,
        },
      }),
    ],
    [
      'appl',
      (address: string) => ({
        type: 'appl' as const,
        applParams: {
          senderAddress: address,
          appId: 67890,
          networkId: 'voi-testnet' as never,
        },
      }),
    ],
  ])(
    'the %s path signs on its params network, not the request network',
    async (_name, build) => {
      // Signing follows the active network: the params network is active here,
      // the request-level networkId is not.
      setActiveNetworkResolver(() => 'voi-testnet');
      const account = accountOf(`net-${_name}`, AccountType.STANDARD);
      mockGetInstance.mockReturnValue({
        getSuggestedParams: jest.fn().mockResolvedValue({
          fee: 1000,
          firstValid: 1,
          lastValid: 1001,
          genesisID: 'voi-test-v1',
          genesisHash: new Uint8Array(32),
          flatFee: true,
          minFee: 1000,
        }),
        submitTransaction: jest
          .fn()
          .mockResolvedValue({ txId: 'TXID', confirmed: true }),
      });

      const result = await signer.signTransaction({
        ...build(account.address),
        account,
        networkId: 'algorand-mainnet' as never,
      } as UnifiedTransactionRequest);

      expect(result.success).toBe(true);
      expect(mockGetInstance).toHaveBeenCalledWith('voi-testnet');
      expect(mockSignTransaction.mock.calls[0][3]).toBe('voi-testnet');
    }
  );

  it.each([
    [
      'keyreg',
      {
        type: 'keyreg' as const,
        keyregParams: { address: 'SOMEONE_ELSE', goOffline: true },
      },
    ],
    [
      'appl',
      {
        type: 'appl' as const,
        applParams: { senderAddress: 'SOMEONE_ELSE', appId: 1 },
      },
    ],
  ])(
    'refuses a %s whose sender is not the signing account',
    async (_name, request) => {
      const account = accountOf(`mismatch-${_name}`, AccountType.STANDARD);
      const result = await signer.signTransaction({
        ...request,
        account,
      } as UnifiedTransactionRequest);
      expect(result.success).toBe(false);
      expect(result.error?.message).toMatch(/sender does not match/i);
      expect(mockSignTransaction).not.toHaveBeenCalled();
    }
  );

  it('does not add a route lookup for non-WATCH accounts', async () => {
    const account = accountOf('std-no-lookup', AccountType.STANDARD);
    await signer.signTransaction({
      type: 'voi_transfer',
      account,
      transferParams: transferParams(),
    });
    expect(mockResolveSigningRoute).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Validation + top-level error/callback contract
// ===========================================================================

describe('signTransaction — validation and callback contract', () => {
  it('rejects a missing account before any auth-success callback', async () => {
    const { cb, fns } = makeCallbacks();

    const result = await signer.signTransaction(
      { type: 'voi_transfer', account: undefined as never },
      cb
    );

    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/account is required/i);
    // onAuthStart fired, but validation threw before success/signing callbacks.
    expect(fns.onAuthStart).toHaveBeenCalledTimes(1);
    expect(fns.onAuthSuccess).not.toHaveBeenCalled();
    expect(fns.onSigningStart).not.toHaveBeenCalled();
    expect(fns.onError).toHaveBeenCalledWith(result.error);
    expect(fns.onComplete).toHaveBeenCalledWith(result);
  });

  it('rejects a missing transaction type', async () => {
    const account = accountOf('notype', AccountType.STANDARD);
    const result = await signer.signTransaction({
      type: undefined as never,
      account,
    });
    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/transaction type is required/i);
  });

  it.each([
    ['voi_transfer', /transfer parameters required/i],
    ['rekey', /rekey parameters required/i],
    ['batch_transaction', /batch parameters required/i],
    ['keyreg', /keyreg parameters required/i],
    ['appl', /application parameters required/i],
  ] as const)(
    'rejects %s when its required params are missing',
    async (type, pattern) => {
      const account = accountOf(`missing-${type}`, AccountType.STANDARD);
      const result = await signer.signTransaction({
        type,
        account,
      } as UnifiedTransactionRequest);
      expect(result.success).toBe(false);
      expect(result.error?.message).toMatch(pattern);
    }
  );

  it('rejects an unsupported transaction type at the router', async () => {
    const account = accountOf('bogus', AccountType.STANDARD);
    // A type that passes the (presence-only) validator but has no route.
    const result = await signer.signTransaction({
      type: 'not_a_real_type' as never,
      account,
    });
    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(/unsupported transaction type/i);
  });

  it('fires the success-phase callbacks in order on the happy path', async () => {
    const account = accountOf('order', AccountType.STANDARD);
    const { cb, order, fns } = makeCallbacks();

    await signer.signTransaction(
      {
        type: 'voi_transfer',
        account,
        transferParams: { toAddress: 'x', amount: 1 } as never,
      },
      cb
    );

    // Auth -> signing precede completion; onError never fires on success.
    expect(order.slice(0, 3)).toEqual([
      'onAuthStart',
      'onAuthSuccess',
      'onSigningStart',
    ]);
    expect(order[order.length - 1]).toBe('onComplete');
    expect(fns.onError).not.toHaveBeenCalled();
  });

  it('does not throw when called without any callbacks', async () => {
    const account = accountOf('nocb', AccountType.STANDARD);
    await expect(
      signer.signTransaction({
        type: 'voi_transfer',
        account,
        transferParams: { toAddress: 'x', amount: 1 } as never,
      })
    ).resolves.toMatchObject({ success: true });
  });
});

// ===========================================================================
// TASK-259 — multi-account signing, gated on the review screen's signer list.
//
// PR 1 kept eligibility narrow (DR-13) because the review screen could only
// name ONE account. TASK-259 widens it to every account the screen NAMES, so
// these tests pin the new contract from the signer's side: the reviewed-signer
// list is the authorization boundary, and an entry whose sender is absent from
// it is answered with ARC-0001 `null` no matter what the dApp asked for.
// ===========================================================================

describe('signWalletConnectBatch — multi-account signer list (TASK-259)', () => {
  const VOI = NetworkId.VOI_MAINNET;

  it('signs for EVERY account the review screen named, at the right indexes', async () => {
    const a = accountOf('multi-a', AccountType.STANDARD);
    const b = accountOf('multi-b', AccountType.STANDARD);

    const txnA = payOn(VOI, a.address, 1);
    const txnB = payOn(VOI, b.address, 2);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: a,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txnA) }, { txn: unsignedB64(txnB) }],
        // Both accounts appeared in the screen's signer list.
        reviewedSigners: [a.address, b.address],
        sessionBinding: bindingFor(VOI, [a.address, b.address]),
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];
    expect(signed).toHaveLength(2);

    const blobA = new Uint8Array(Buffer.from(signed[0] as string, 'base64'));
    const blobB = new Uint8Array(Buffer.from(signed[1] as string, 'base64'));
    expect(blobIsSignedBy(blobA, a.address)).toBe(true);
    expect(blobIsSignedBy(blobB, b.address)).toBe(true);
    expect(algosdk.decodeSignedTransaction(blobA).txn.txID()).toBe(txnA.txID());
    expect(algosdk.decodeSignedTransaction(blobB).txn.txID()).toBe(txnB.txID());
  });

  it('declines a session-approved sender that the signer list did NOT name', async () => {
    const shown = accountOf('multi-shown', AccountType.STANDARD);
    const hidden = accountOf('multi-hidden', AccountType.STANDARD);

    const txnShown = payOn(VOI, shown.address, 1);
    const txnHidden = payOn(VOI, hidden.address, 2);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: shown,
      pin: '1234',
      walletConnectParams: {
        transactions: [
          { txn: unsignedB64(txnShown) },
          // The dApp designates `hidden` and the session approves it, but the
          // review screen never showed it as a signer.
          { txn: unsignedB64(txnHidden), signers: [hidden.address] },
        ],
        reviewedSigners: [shown.address],
        sessionBinding: bindingFor(VOI, [shown.address, hidden.address]),
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];
    expect(signed[1]).toBeNull();
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction).toHaveBeenCalledWith(
      expect.anything(),
      shown.address,
      '1234',
      VOI,
      undefined,
      // An ed25519 entry gets no post-quantum opt-in.
      undefined
    );
  });

  it('still honours `signers: []` for an account that IS in the signer list', async () => {
    const a = accountOf('multi-excluded', AccountType.STANDARD);
    const txn = payOn(VOI, a.address, 1);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: a,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn), signers: [] }],
        reviewedSigners: [a.address],
        sessionBinding: bindingFor(VOI, [a.address]),
      },
    });

    expect((result.signedTransactions as (string | null)[])[0]).toBeNull();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('declines a named signer the LIVE session dropped mid-review (DR-5 intersection)', async () => {
    const kept = accountOf('multi-kept', AccountType.STANDARD);
    const dropped = accountOf('multi-dropped', AccountType.STANDARD);

    const txnKept = payOn(VOI, kept.address, 1);
    const txnDropped = payOn(VOI, dropped.address, 2);

    const binding = bindingFor(VOI, [kept.address, dropped.address]);
    // The session drops `dropped` while the user is reviewing / authenticating.
    liveApprovedAccounts = [`${chainIdOf(VOI)}:${kept.address}`];

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: kept,
      pin: '1234',
      walletConnectParams: {
        transactions: [
          { txn: unsignedB64(txnKept) },
          { txn: unsignedB64(txnDropped) },
        ],
        reviewedSigners: [kept.address, dropped.address],
        sessionBinding: binding,
      },
    });

    expect(result.success).toBe(true);
    const signed = result.signedTransactions as (string | null)[];
    // Shown-then-declined is safe; signed-without-being-shown is not.
    expect(signed[1]).toBeNull();
    expect(signed[0]).not.toBeNull();
  });

  it('signs sequentially when the caller flags a device-backed signer', async () => {
    const a = accountOf('multi-seq', AccountType.STANDARD);
    const txns = [1, 2, 3].map((n) => payOn(VOI, a.address, n));
    const { releases } = installGatedSigner();

    const pending = signer.signTransaction({
      type: 'batch_transaction',
      account: a,
      pin: '1234',
      walletConnectParams: {
        transactions: txns.map((t) => ({ txn: unsignedB64(t) })),
        reviewedSigners: [a.address],
        // The screen resolved a Ledger route for the signer, so the batch must
        // not fan out concurrently onto one device.
        sequentialSigning: true,
        sessionBinding: bindingFor(VOI, [a.address]),
      },
    });

    await flushMicrotasks();
    expect(releases).toHaveLength(1);
    releases[0]();
    await flushMicrotasks();
    expect(releases).toHaveLength(2);
    releases[1]();
    await flushMicrotasks();
    releases[2]();

    await expect(pending).resolves.toMatchObject({ success: true });
  });

  it('keeps a sparse decoded cache index-aligned (DR-9)', async () => {
    const a = accountOf('multi-cache', AccountType.STANDARD);
    const txnA = payOn(VOI, a.address, 1);
    const txnB = payOn(VOI, a.address, 2);

    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account: a,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txnA) }, { txn: unsignedB64(txnB) }],
        reviewedSigners: [a.address],
        // Slot 0 could not be decoded by the caller; the hole must not shift
        // slot 1's transaction onto slot 0's bytes.
        decodedTransactions: [undefined, txnB],
        sessionBinding: bindingFor(VOI, [a.address]),
      },
    });

    const signed = result.signedTransactions as string[];
    expect(
      algosdk
        .decodeSignedTransaction(
          new Uint8Array(Buffer.from(signed[0], 'base64'))
        )
        .txn.txID()
    ).toBe(txnA.txID());
    expect(
      algosdk
        .decodeSignedTransaction(
          new Uint8Array(Buffer.from(signed[1], 'base64'))
        )
        .txn.txID()
    ).toBe(txnB.txID());
  });
});

// DEFECT: abort at the next loop head used to bypass both cache clear calls.
it('abortClearsPrivateKeyCache', async () => {
  const account = accountOf('abort-cache', AccountType.STANDARD);
  const abort = new AbortController();
  mockSignTransaction.mockImplementationOnce(async (txn, address) => {
    const blob = realSign(txn, address);
    abort.abort();
    return blob;
  });
  const result = await signer.signTransaction(
    {
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [1, 2].map((amount) => ({
          txn: unsignedB64(
            payOn(NetworkId.VOI_MAINNET, account.address, amount)
          ),
        })),
        reviewedSigners: [account.address],
        sequentialSigning: true,
        sessionBinding: bindingFor(NetworkId.VOI_MAINNET, [account.address]),
      },
    },
    undefined,
    { signal: abort.signal }
  );
  expect(result.success).toBe(false);
  expect(mockSignTransaction).toHaveBeenCalledTimes(1);
  expect(mockClearCache).toHaveBeenCalled();
});

// REGRESSION: cleanup precedes success notification and also runs on a throw.
it.each(['success', 'throw'] as const)(
  'batchClearsPrivateKeyCache:%s',
  async (exit) => {
    const account = accountOf('cache-' + exit, AccountType.STANDARD);
    if (exit === 'throw')
      mockSignTransaction.mockRejectedValueOnce(new Error('device failed'));
    const result = await signer.signTransaction(
      {
        type: 'batch_transaction',
        account,
        pin: '1234',
        walletConnectParams: {
          transactions: [
            {
              txn: unsignedB64(
                payOn(NetworkId.VOI_MAINNET, account.address, 1)
              ),
            },
          ],
          reviewedSigners: [account.address],
          sessionBinding: bindingFor(NetworkId.VOI_MAINNET, [account.address]),
        },
      },
      {
        onNetworkSubmit: () => expect(mockClearCache).toHaveBeenCalled(),
      }
    );
    expect(result.success).toBe(exit === 'success');
    expect(mockClearCache).toHaveBeenCalled();
  }
);

// ===========================================================================
// Cancel signal on the non-batch paths
// ===========================================================================

describe('signTransaction — cancel signal on non-batch paths', () => {
  const transferParams = {
    toAddress: 'ignored-by-mock',
    amount: 1000,
  } as unknown as UnifiedTransactionRequest['transferParams'];

  it.each([
    ['voi_transfer', 'sendTransaction'],
    ['asa_transfer', 'sendTransaction'],
    ['arc200_transfer', 'sendTransaction'],
    ['arc72_transfer', 'sendTransaction'],
    ['rekey', 'sendRekeyTransaction'],
    ['rekey_reverse', 'sendRekeyReverseTransaction'],
  ] as const)('threadsSignalToNonBatchPaths:%s', async (type, method) => {
    const account = accountOf(`signal-${type}`, AccountType.LEDGER);
    const target = makeAccount(`signal-target-${type}`).addr;
    const controller = new AbortController();
    const result = await signer.signTransaction(
      {
        type,
        account,
        transferParams,
        rekeyParams: {
          fromAddress: account.address,
          rekeyToAddress: target,
        },
      },
      undefined,
      { signal: controller.signal }
    );
    expect(result.success).toBe(true);
    expect(mockTxService[method]).toHaveBeenCalledTimes(1);
    expect(mockTxService[method].mock.calls[0][4]?.signal).toBe(
      controller.signal
    );
  });

  it.each(['keyreg', 'appl'] as const)(
    'keyregApplAbortAfterSignDoesNotSubmit:%s',
    async (type) => {
      const account = accountOf(`signal-${type}`, AccountType.LEDGER);
      const sendRaw = jest.fn(async () => ({
        txId: 'TXID_SIGNAL',
        confirmed: true,
      }));
      mockGetInstance.mockReturnValue(
        makeAlgod({ submitTransaction: sendRaw })
      );
      const controller = new AbortController();
      mockSignTransaction.mockImplementationOnce(
        async (txn: algosdk.Transaction, address: string) => {
          controller.abort();
          return realSign(txn, address);
        }
      );
      const { cb, fns } = makeCallbacks();
      const result = await signer.signTransaction(
        {
          type,
          account,
          keyregParams: { address: account.address, goOffline: true },
          applParams: { senderAddress: account.address, appId: 67890 },
        },
        cb,
        { signal: controller.signal }
      );
      expect(mockSignTransaction).toHaveBeenCalledTimes(1);
      expect(result.success).toBe(false);
      expect(result.error?.message).toBe('Signing cancelled');
      expect(sendRaw).not.toHaveBeenCalled();
      expect(fns.onNetworkSubmit).not.toHaveBeenCalled();
    }
  );

  it.each(['keyreg', 'appl'] as const)(
    'keyregApplPassSignalToKeyManager:%s',
    async (type) => {
      const account = accountOf(`signal-pass-${type}`, AccountType.LEDGER);
      mockGetInstance.mockReturnValue(
        makeAlgod({
          submitTransaction: jest.fn(async () => ({
            txId: 'TXID_SIGNAL_PASS',
            confirmed: true,
          })),
        })
      );
      const controller = new AbortController();
      const result = await signer.signTransaction(
        {
          type,
          account,
          keyregParams: { address: account.address, goOffline: true },
          applParams: { senderAddress: account.address, appId: 67890 },
        },
        undefined,
        { signal: controller.signal }
      );
      expect(result.success).toBe(true);
      expect(mockSignTransaction).toHaveBeenCalledTimes(1);
      expect(mockSignTransaction.mock.calls[0][4]).toBe(controller.signal);
    }
  );

  it.each([true, false])(
    'walletConnectBatchPassesSignalToKeyManager:sequential=%s',
    async (sequentialSigning) => {
      const account = accountOf(
        `signal-batch-${sequentialSigning}`,
        AccountType.STANDARD
      );
      const controller = new AbortController();
      const result = await signer.signTransaction(
        {
          type: 'batch_transaction',
          account,
          pin: '1234',
          walletConnectParams: {
            transactions: [1, 2].map((amount) => ({
              txn: unsignedB64(
                payOn(NetworkId.VOI_MAINNET, account.address, amount)
              ),
            })),
            reviewedSigners: [account.address],
            sequentialSigning,
            sessionBinding: bindingFor(NetworkId.VOI_MAINNET, [
              account.address,
            ]),
          },
        },
        undefined,
        { signal: controller.signal }
      );
      expect(result.success).toBe(true);
      expect(mockSignTransaction).toHaveBeenCalledTimes(2);
      for (const call of mockSignTransaction.mock.calls) {
        expect(call[4]).toBe(controller.signal);
      }
    }
  );
});

// An abort that is not the user's Cancel (a lapse) must not read as a device
// rejection: an entry that fails after the abort ends the batch as cancelled.
describe('signWalletConnectBatch — entry failure after an abort', () => {
  function batchRequest(
    label: string,
    sequentialSigning: boolean
  ): UnifiedTransactionRequest {
    const account = accountOf(
      label,
      sequentialSigning ? AccountType.LEDGER : AccountType.STANDARD
    );
    return {
      type: 'batch_transaction',
      account,
      pin: sequentialSigning ? undefined : '1234',
      walletConnectParams: {
        transactions: [1, 2].map((amount) => ({
          txn: unsignedB64(
            payOn(NetworkId.VOI_MAINNET, account.address, amount)
          ),
        })),
        reviewedSigners: [account.address],
        sequentialSigning,
        sessionBinding: bindingFor(NetworkId.VOI_MAINNET, [account.address]),
      },
    };
  }

  function pendingEntries(): {
    reject: (index: number, error: Error) => void;
  } {
    const rejects: ((error: Error) => void)[] = [];
    mockSignTransaction.mockImplementation(
      () =>
        new Promise<Uint8Array>((_resolve, reject) => {
          rejects.push(reject);
        })
    );
    return { reject: (index, error) => rejects[index](error) };
  }

  it.each([true, false])(
    'abortedEntryFailureEndsCancelledWithoutOnLedgerRejected:sequential=%s',
    async (sequentialSigning) => {
      const entries = pendingEntries();
      const controller = new AbortController();
      const { cb, fns } = makeCallbacks();
      const pending = signer.signTransaction(
        batchRequest(`abort-entry-${sequentialSigning}`, sequentialSigning),
        cb,
        { signal: controller.signal }
      );
      await flushMicrotasks();
      expect(mockSignTransaction).toHaveBeenCalledTimes(
        sequentialSigning ? 1 : 2
      );
      mockClearCache.mockClear();
      controller.abort();
      entries.reject(0, new Error('Signing cancelled'));
      const result = await pending;

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe('Signing cancelled');
      expect(fns.onLedgerRejected).not.toHaveBeenCalled();
      expect(fns.onError).not.toHaveBeenCalled();
      expect(fns.onComplete).toHaveBeenCalledWith(result);
      expect(mockClearCache).toHaveBeenCalled();
      expect(mockSignTransaction).toHaveBeenCalledTimes(
        sequentialSigning ? 1 : 2
      );
    }
  );

  // The device's own rejection after an abort is still the user's reject.
  it.each([true, false])(
    'deviceRejectionAfterAbortCallsOnLedgerRejected:sequential=%s',
    async (sequentialSigning) => {
      const entries = pendingEntries();
      const controller = new AbortController();
      const { cb, fns } = makeCallbacks();
      const pending = signer.signTransaction(
        batchRequest(`abort-reject-${sequentialSigning}`, sequentialSigning),
        cb,
        { signal: controller.signal }
      );
      await flushMicrotasks();
      controller.abort();
      entries.reject(0, new Error('Transaction rejected on Ledger device'));
      const result = await pending;

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe(
        'Transaction rejected on Ledger device'
      );
      expect(fns.onLedgerRejected).toHaveBeenCalledTimes(1);
      expect(fns.onLedgerRejected.mock.calls[0][0].error.message).toBe(
        'Transaction rejected on Ledger device'
      );
    }
  );

  it.each([true, false])(
    'entryFailureWithoutAbortCallsOnLedgerRejected:sequential=%s',
    async (sequentialSigning) => {
      const entries = pendingEntries();
      const controller = new AbortController();
      const { cb, fns } = makeCallbacks();
      const pending = signer.signTransaction(
        batchRequest(`reject-entry-${sequentialSigning}`, sequentialSigning),
        cb,
        { signal: controller.signal }
      );
      await flushMicrotasks();
      entries.reject(0, new Error('Transaction rejected on Ledger device'));
      const result = await pending;

      expect(result.success).toBe(false);
      expect(fns.onLedgerRejected).toHaveBeenCalledTimes(1);
      expect(fns.onLedgerRejected.mock.calls[0][0]).toMatchObject({
        index: 1,
        total: 2,
      });
      expect(fns.onError).toHaveBeenCalledTimes(1);
    }
  );
});

describe('post-send callback isolation', () => {
  it.each(['keyreg', 'appl'] as const)(
    '%s stays successful when onNetworkConfirmed throws',
    async (type) => {
      const account = accountOf(
        `confirmed-callback-${type}`,
        AccountType.STANDARD
      );
      const error = new TypeError('private callback details');
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const { cb, fns } = makeCallbacks();
      fns.onNetworkConfirmed.mockImplementation(() => {
        throw error;
      });
      try {
        const result = await signer.signTransaction(
          {
            type,
            account,
            pin: '1234',
            keyregParams: { address: account.address, goOffline: true },
            applParams: { senderAddress: account.address, appId: 67890 },
          },
          cb
        );
        expect(result).toEqual({
          success: true,
          transactionId: 'TXID_NETWORK',
        });
        expect(fns.onNetworkConfirmed).toHaveBeenCalledWith('TXID_NETWORK');
        expect(fns.onError).not.toHaveBeenCalled();
        expect(fns.onComplete).toHaveBeenCalledTimes(1);
        expect(fns.onComplete).toHaveBeenCalledWith(result);
        expect(warn.mock.calls).toEqual([
          [
            '[UnifiedSigner] onNetworkConfirmed callback failed',
            errorKind(error),
          ],
        ]);
      } finally {
        warn.mockRestore();
      }
    }
  );

  it('returns success when the success onComplete callback throws', async () => {
    const account = accountOf('complete-callback', AccountType.STANDARD);
    const error = new TypeError('private callback details');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { cb, fns } = makeCallbacks();
    fns.onComplete.mockImplementationOnce(() => {
      throw error;
    });
    try {
      const result = await signer.signTransaction(
        {
          type: 'keyreg',
          account,
          pin: '1234',
          keyregParams: { address: account.address, goOffline: true },
        },
        cb
      );
      expect(result).toEqual({ success: true, transactionId: 'TXID_NETWORK' });
      expect(fns.onError).not.toHaveBeenCalled();
      expect(fns.onComplete).toHaveBeenCalledTimes(1);
      expect(fns.onComplete).toHaveBeenCalledWith(result);
      expect(warn.mock.calls).toEqual([
        ['[UnifiedSigner] onComplete callback failed', errorKind(error)],
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});

// A custom network binds like any other for a batch the wallet built on it,
// but a WalletConnect binding is always a built-in chain, so a dApp can't get
// a custom-genesis transaction signed under it.
describe('chain binding on a custom network', () => {
  const custom = customConfig();
  beforeEach(() => setCustomNetworks([custom]));
  afterEach(() => setCustomNetworks([]));

  const payOnCustom = (sender: string, amount: number) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender,
      receiver: sender,
      amount,
      suggestedParams: {
        ...paramsFor(NetworkId.VOI_MAINNET),
        genesisID: custom.genesisId,
        genesisHash: new Uint8Array(Buffer.from(custom.genesisHash, 'base64')),
      },
    });

  it('an in-app batch on the custom network passes the binding', async () => {
    const account = accountOf('bind-custom-inapp', AccountType.STANDARD);
    const txn = payOnCustom(account.address, 1);
    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      networkId: custom.id,
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: null,
      },
    });
    expect(result.error?.message).toBeUndefined();
    expect(result.success).toBe(true);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][3]).toBe(custom.id);
  });

  it('a Voi WalletConnect binding with a custom-genesis transaction is rejected', async () => {
    const account = accountOf('bind-custom-wc', AccountType.STANDARD);
    const txn = payOnCustom(account.address, 1);
    const result = await signer.signTransaction({
      type: 'batch_transaction',
      account,
      pin: '1234',
      walletConnectParams: {
        transactions: [{ txn: unsignedB64(txn) }],
        reviewedSigners: [account.address],
        sessionBinding: bindingFor(NetworkId.VOI_MAINNET, [account.address]),
      },
    });
    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(
      /is for Fixture \(Unverified\), but this request is for Voi Network/
    );
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });
});
