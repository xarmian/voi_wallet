// TASK-156 — P0 unit tests for SecureKeyManager (src/services/secure/keyManager.ts).
//
// Scope: wallet lookup, rekey-aware signing, key cleanup after use, and error
// paths. These are the highest-risk key/signing surfaces in the wallet.
//
// SECURITY / DR-3 (non-negotiable): every key and signature exercised here is
// REAL crypto. Accounts come from the shared algosdk-derived fixtures
// (`makeAccount`), signatures are produced by the real `algosdk.signTransaction`
// inside the code under test, and verified independently with tweetnacl over
// `Transaction.bytesToSign()`. There is NO fabricated/mocked private key or
// signature anywhere. The ONLY things mocked are the boundaries the task allows:
//   - the secure-store layer (`AccountSecureStorage`) — it hands back a REAL
//     fixture secret key (a copy, so the manager's `fill(0)` cannot corrupt the
//     canonical fixture bytes) exactly as the real store would return real bytes;
//   - the Ledger leaf transports (`@/services/ledger/*`), which pull in native
//     BLE/HID modules that can't load under jest;
//   - the wallet registry + network rekey lookup, which are I/O the manager
//     merely reads from.
//
// No key/mnemonic material is ever written to logs by these tests, and one test
// actively asserts the manager itself does not leak key material to the console.

// ---------------------------------------------------------------------------
// Mock control surface (declared before jest.mock factories reference them).
// ---------------------------------------------------------------------------

const mockGetCurrentWallet = jest.fn();
const mockUpdateLedgerAccountDevice = jest.fn(
  async (..._args: unknown[]) => {}
);
const mockSecureGetPrivateKey = jest.fn();
const mockGetAccountRekeyInfo = jest.fn();
const mockFindSigningAccount = jest.fn();

const mockNetworkGetInstance = jest.fn((..._args: unknown[]) => ({
  getAccountRekeyInfo: (...args: unknown[]) => mockGetAccountRekeyInfo(...args),
}));

const mockLedgerSignAuth = jest.fn();
const mockLedgerSignTransaction = jest.fn();
const mockLedgerVerifyApp = jest.fn(async (..._args: unknown[]) => {});
const mockGetConnectedDevice = jest.fn((): { id: string } | null => null);
const mockGetDevices = jest.fn((): unknown[] => []);

const mockProbeSecretPresence = jest.fn(async (..._args: unknown[]) => false);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
    updateLedgerAccountDevice: (...args: unknown[]) =>
      mockUpdateLedgerAccountDevice(...args),
  },
}));

jest.mock('../AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockSecureGetPrivateKey(...args),
    probeSecretPresenceStrict: (...args: unknown[]) =>
      mockProbeSecretPresence(...args),
  },
}));

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (...args: unknown[]) => mockNetworkGetInstance(...args),
  },
}));

jest.mock('@/store/walletStore', () => ({
  getRekeyStateStrict: async (address: string, networkId: NetworkId) => {
    const { deriveRekeyState } = require('@/services/wallet/rekeyState');
    const info = await mockNetworkGetInstance(networkId).getAccountRekeyInfo(
      address,
      true
    );
    const wallet = await mockGetCurrentWallet();
    const accounts = wallet?.accounts ?? [];
    // Mirrors the real strict path: a REKEYED signer counts once its own key
    // is probed present (TASK-425 U3).
    const signingAddress = info.isRekeyed ? info.authAddress : address;
    const ownKeyIds = new Set<string>();
    for (const account of accounts) {
      if (account.type === 'rekeyed' && account.address === signingAddress) {
        // A probe error propagates, as in the real strict path.
        let present: boolean;
        try {
          present = await mockProbeSecretPresence(account.id);
        } catch {
          throw new Error('Signer custody unavailable');
        }
        if (present) ownKeyIds.add(account.id);
      }
    }
    return deriveRekeyState(address, info, accounts, ownKeyIds);
  },
}));
jest.mock('@/services/ledger/simpleLedgerSigner', () => ({
  simpleLedgerSigner: {},
}));

jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {
    signAuthRequest: (...args: unknown[]) => mockLedgerSignAuth(...args),
    signTransaction: (...args: unknown[]) => mockLedgerSignTransaction(...args),
    verifyApp: (...args: unknown[]) => mockLedgerVerifyApp(...args),
  },
}));

jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => mockGetConnectedDevice(),
    getDevices: () => mockGetDevices(),
    initialize: jest.fn(async () => {}),
    waitForDevice: jest.fn(async () => undefined),
    connect: jest.fn(async () => {}),
    disconnect: jest.fn(async () => {}),
  },
}));

import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import nacl from 'tweetnacl';

import { NetworkId } from '@/types/network';
import {
  AccountType,
  AuthenticationRequiredError,
  LedgerAccountError,
  type LedgerAccountMetadata,
  LedgerUserRejectedError,
} from '@/types/wallet';
import { isUserRejection } from '@/services/auth/userRejection';
import { ledgerTransportService } from '@/services/ledger/transport';
import { AppLockSignal } from '../appLockState';
import { getLedgerActivity } from '@/services/ledger/activity';
import { v1 } from '@/services/ledger/__tests__/authVectors';
import { SecureKeyManager } from '../keyManager';
import { registerFreshAuthPrompter, withFreshAuth } from '../freshAuth';
import { SimplifiedKeyManager } from '../simplifiedKeyManager';
import {
  makeAccount,
  paymentTxn,
  SUGGESTED_PARAMS,
  type TestAccount,
} from '@/__tests__/fixtures/algorand';
import { PermanentNonParticipationError } from '@/utils/keyregSafety';

async function revealMnemonic(address: string): Promise<string> {
  const unregister = registerFreshAuthPrompter(async () => true);
  try {
    return await withFreshAuth('reveal_recovery_phrase', (cap) =>
      SecureKeyManager.revealMnemonic(address, cap)
    );
  } finally {
    unregister();
  }
}

// ---------------------------------------------------------------------------
// Fixtures — real, deterministic, algosdk-derived accounts.
// ---------------------------------------------------------------------------

const OWNER = makeAccount('keymanager:owner'); // standard, signs for itself
const AUTH = makeAccount('keymanager:auth-signer'); // holds the rekey signing key
const REKEYED = makeAccount('keymanager:rekeyed'); // rekeyed away to AUTH
const OTHER = makeAccount('keymanager:other'); // unrelated, never in wallet
const LEDGER = makeAccount('keymanager:ledger'); // hardware-controlled

/** Registry mapping account id -> the REAL fixture secret key (64-byte sk). */
const keyRegistry = new Map<string, Uint8Array>();
/** Every key buffer handed out by the (mocked) secure store, for cleanup asserts. */
let handedOutKeys: Uint8Array[] = [];

function standardAccount(acct: TestAccount, id: string) {
  keyRegistry.set(id, acct.sk);
  return {
    id,
    address: acct.addr,
    publicKey: Buffer.from(acct.pk).toString('hex'),
    type: AccountType.STANDARD,
    mnemonic: acct.mnemonic,
    hasBackup: true,
    backupVerified: false,
    isHidden: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    lastUsed: '2024-01-01T00:00:00.000Z',
  };
}

function watchAccount(acct: TestAccount, id: string) {
  return {
    id,
    address: acct.addr,
    publicKey: Buffer.from(acct.pk).toString('hex'),
    type: AccountType.WATCH,
    isHidden: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    lastUsed: '2024-01-01T00:00:00.000Z',
  };
}

function ledgerAccount(acct: TestAccount, id: string) {
  return {
    id,
    address: acct.addr,
    publicKey: Buffer.from(acct.pk).toString('hex'),
    type: AccountType.LEDGER,
    deviceId: `device-${id}`,
    derivationIndex: 0,
    derivationPath: "44'/283'/0'/0/0",
    deviceName: 'Test Ledger',
    isHidden: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    lastUsed: '2024-01-01T00:00:00.000Z',
  };
}

function setWallet(accounts: unknown[]) {
  mockGetCurrentWallet.mockResolvedValue({
    id: 'wallet-1',
    version: '2.0',
    createdAt: '2024-01-01T00:00:00.000Z',
    accounts,
  });
}

/**
 * Verify (independently, via tweetnacl over the real bytesToSign) that a signed
 * blob (a) is a signature over the SAME transaction that was submitted for
 * signing — not some other transaction signed with the right key — (b) carries a
 * valid Ed25519 signature for `expectedSignerPk` (and, when `opts.notSignerPk`
 * is given, does NOT verify against that other key), and (c) carries the correct
 * Algorand auth-address (`sgnr`) framing: for rekeyed signing the signer differs
 * from the sender so the blob MUST encode `sgnr = opts.authAddr` or Algorand
 * rejects it; for direct signing `sgnr` MUST be absent.
 */
function assertSignedBy(
  blob: Uint8Array,
  expectedTxn: algosdk.Transaction,
  expectedSignerPk: Uint8Array,
  opts: { notSignerPk?: Uint8Array; authAddr?: string } = {}
) {
  const { notSignerPk, authAddr } = opts;
  const decoded = algosdk.decodeSignedTransaction(blob);
  expect(decoded.sig).toBeDefined();
  const message = decoded.txn.bytesToSign();
  // The blob must sign the exact transaction we handed in (same bytes-to-sign
  // and same sender), so a "signs the wrong txn with the right key" regression
  // is caught rather than silently passing.
  expect(Buffer.compare(message, expectedTxn.bytesToSign())).toBe(0);
  expect(decoded.txn.sender.toString()).toBe(expectedTxn.sender.toString());
  expect(
    nacl.sign.detached.verify(message, decoded.sig!, expectedSignerPk)
  ).toBe(true);
  if (notSignerPk) {
    expect(nacl.sign.detached.verify(message, decoded.sig!, notSignerPk)).toBe(
      false
    );
  }
  // Algorand-compat: rekeyed signatures must be framed with the auth address.
  if (authAddr) {
    expect(decoded.sgnr?.toString()).toBe(authAddr);
  } else {
    expect(decoded.sgnr).toBeUndefined();
  }
}

/**
 * Derive the Algorand address for a mnemonic and immediately zero the throwaway
 * secret key algosdk materializes, so no live key bytes linger in the test after
 * we have read the (public) address.
 */
function addressForMnemonic(mnemonic: string): string {
  const { addr, sk } = algosdk.mnemonicToSecretKey(mnemonic);
  try {
    return addr.toString();
  } finally {
    sk.fill(0);
  }
}

/**
 * Recursively collect every string and byte-sequence reachable from a logged
 * console argument, rendering byte sequences (Uint8Array/Buffer, incl. ones
 * NESTED inside objects/arrays such as `console.error({ privateKey })`) in hex,
 * base64, and decimal-joined form so the leak scan cannot be evaded by wrapping
 * a key in a structure.
 */
function collectLoggable(value: unknown, out: string[], depth = 0): void {
  if (value == null || depth > 6) return;
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const buf = Buffer.from(value as Uint8Array);
    out.push(
      buf.toString('hex'),
      buf.toString('base64'),
      Array.from(buf).join(',')
    );
    return;
  }
  if (value instanceof Error) {
    out.push(value.message, value.stack ?? '');
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLoggable(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value))
      collectLoggable(item, out, depth + 1);
    return;
  }
}

beforeEach(() => {
  keyRegistry.clear();
  handedOutKeys = [];

  mockGetCurrentWallet.mockReset();
  mockGetCurrentWallet.mockResolvedValue(null);

  mockSecureGetPrivateKey.mockReset();
  mockSecureGetPrivateKey.mockImplementation(async (id: string) => {
    const sk = keyRegistry.get(id);
    if (!sk) {
      throw new Error(`No key stored for account ${id}`);
    }
    // Hand out a COPY of the real key so the manager's fill(0) cleanup cannot
    // corrupt the canonical fixture bytes; capture it to assert it was zeroed.
    const copy = Uint8Array.from(sk);
    handedOutKeys.push(copy);
    return copy;
  });

  mockGetAccountRekeyInfo.mockReset();
  mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });

  mockNetworkGetInstance.mockClear();
  mockFindSigningAccount.mockReset();
  mockUpdateLedgerAccountDevice.mockClear();
  mockLedgerSignTransaction.mockReset();
  mockLedgerVerifyApp.mockClear();
  mockGetConnectedDevice.mockReset();
  mockGetConnectedDevice.mockReturnValue(null);
  mockGetDevices.mockReset();
  mockGetDevices.mockReturnValue([]);
});

afterEach(() => {
  // Key hygiene: zero every copy the (mocked) secure store handed out, even the
  // ones the manager under test did not itself wipe (e.g. bare getPrivateKey,
  // whose caller owns cleanup). The canonical fixture keys in `keyRegistry` are
  // deliberately NOT zeroed here — they are the shared module-global originals
  // and are throwaway, deterministic, label-derived test keys (never real user
  // material). Zeroing the handed-out copies keeps live key bytes from lingering
  // across tests without corrupting the fixtures.
  for (const key of handedOutKeys) {
    key.fill(0);
  }
});

// ===========================================================================
// getPrivateKey — wallet lookup + error paths
// ===========================================================================

describe('SecureKeyManager.getPrivateKey (wallet lookup)', () => {
  it('returns the real secret key for a matching address', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);

    const key = await SecureKeyManager.getPrivateKey({
      address: OWNER.addr,
      purpose: 'transaction',
    });

    // Byte-for-byte the real algosdk secret key (seed(32)||pubkey(32)).
    // Compared via Buffer.compare so a mismatch reports "0 !== <n>" rather than
    // rendering the raw secret key into CI output.
    expect(Buffer.compare(Buffer.from(key), Buffer.from(OWNER.sk))).toBe(0);
    // Looked the key up by the account's id, not its address.
    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith(
      'acc-owner',
      undefined
    );
  });

  it('forwards the PIN to the secure store', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);

    await SecureKeyManager.getPrivateKey(
      { address: OWNER.addr, purpose: 'export' },
      '123456'
    );

    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith('acc-owner', '123456');
  });

  it('throws when no wallet exists', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);

    await expect(
      SecureKeyManager.getPrivateKey({
        address: OWNER.addr,
        purpose: 'transaction',
      })
    ).rejects.toThrow('No wallet found');
  });

  it('throws when the address is not in the wallet', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);

    await expect(
      SecureKeyManager.getPrivateKey({
        address: OTHER.addr,
        purpose: 'transaction',
      })
    ).rejects.toThrow('Account not found');
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });

  it('preserves AuthenticationRequiredError as-is (not wrapped)', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    mockSecureGetPrivateKey.mockRejectedValueOnce(
      new AuthenticationRequiredError('PIN required')
    );

    await expect(
      SecureKeyManager.getPrivateKey({
        address: OWNER.addr,
        purpose: 'transaction',
      })
    ).rejects.toBeInstanceOf(AuthenticationRequiredError);
  });

  it('wraps non-auth store failures with a descriptive message', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    mockSecureGetPrivateKey.mockRejectedValueOnce(new Error('keystore boom'));

    await expect(
      SecureKeyManager.getPrivateKey({
        address: OWNER.addr,
        purpose: 'transaction',
      })
    ).rejects.toThrow('Failed to retrieve private key: keystore boom');
  });
});

// ===========================================================================
// signTransaction — real signing, rekey-aware resolution
// ===========================================================================

describe('SecureKeyManager.signTransaction (real algosdk signing)', () => {
  it('signs a non-rekeyed standard account with its own key (verifies)', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    const txn = paymentTxn(OWNER.addr);

    const blob = await SecureKeyManager.signTransaction(txn, OWNER.addr);

    // Real signature over THIS transaction, verified independently against the
    // owner's public key.
    assertSignedBy(blob, txn, OWNER.pk, { notSignerPk: OTHER.pk });
    // Signed with the owner's own key material.
    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith(
      'acc-owner',
      undefined
    );
  });

  it('rekey-aware: signs with the AUTH account key, not the sender key', async () => {
    // REKEYED (a watch-only entry we no longer hold the key for) is rekeyed on
    // this network to AUTH, whose standard key we DO hold.
    setWallet([
      watchAccount(REKEYED, 'acc-rekeyed'),
      standardAccount(AUTH, 'acc-auth'),
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: AUTH.addr,
    });
    const txn = paymentTxn(REKEYED.addr);

    const blob = await SecureKeyManager.signTransaction(txn, REKEYED.addr);

    // The signature MUST verify against AUTH's key and MUST NOT verify against
    // the sender's (REKEYED) key — proving rekey resolution picked the right key.
    assertSignedBy(blob, txn, AUTH.pk, {
      notSignerPk: REKEYED.pk,
      authAddr: AUTH.addr,
    });
    // The auth account's id (not the sender's) was used for key retrieval.
    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith('acc-auth', undefined);
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalledWith(
      'acc-rekeyed',
      undefined
    );
    // Rekey status was resolved for the SENDER address (not the auth address)
    // and with skipTimestamp=true — querying the wrong account here would let a
    // multi-network rekey regression slip through.
    expect(mockGetAccountRekeyInfo).toHaveBeenCalledWith(REKEYED.addr, true);
    // The auth key copy the manager signed with was zeroed on the way out.
    expect(handedOutKeys).toHaveLength(1);
    expect(handedOutKeys[0].every((byte) => byte === 0)).toBe(true);
  });

  it('forwards the PIN to the secure store when signing', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    const txn = paymentTxn(OWNER.addr);

    const blob = await SecureKeyManager.signTransaction(
      txn,
      OWNER.addr,
      '654321'
    );

    // A dropped PIN would still produce a valid signature here, so assert the
    // PIN actually reached the secure store rather than only checking the blob.
    assertSignedBy(blob, txn, OWNER.pk);
    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith('acc-owner', '654321');
  });

  it('resolves rekey status on the caller-specified network', async () => {
    setWallet([
      watchAccount(REKEYED, 'acc-rekeyed'),
      standardAccount(AUTH, 'acc-auth'),
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: AUTH.addr,
    });
    const txn = paymentTxn(REKEYED.addr);

    await SecureKeyManager.signTransaction(
      txn,
      REKEYED.addr,
      undefined,
      NetworkId.ALGORAND_MAINNET
    );

    // The network-scoped rekey lookup must target the caller's network, not a
    // hardcoded default — a regression here would resolve rekey state (and thus
    // the signing key) against the wrong network.
    expect(mockNetworkGetInstance).toHaveBeenCalledWith(
      NetworkId.ALGORAND_MAINNET
    );
  });

  it('throws when rekeyed but the signing key is not in the wallet', async () => {
    // Rekeyed to OTHER, which is not present among our accounts.
    setWallet([watchAccount(REKEYED, 'acc-rekeyed')]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: OTHER.addr,
    });
    const txn = paymentTxn(REKEYED.addr);

    await expect(
      SecureKeyManager.signTransaction(txn, REKEYED.addr)
    ).rejects.toThrow('signing key not available');
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });

  it('refuses to sign for a non-rekeyed watch-only account', async () => {
    setWallet([watchAccount(REKEYED, 'acc-watch')]);
    mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });
    const txn = paymentTxn(REKEYED.addr);

    await expect(
      SecureKeyManager.signTransaction(txn, REKEYED.addr)
    ).rejects.toThrow('Cannot sign transactions for watch-only accounts');
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });

  it('throws when the sender address is not in the wallet', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    const txn = paymentTxn(OTHER.addr);

    await expect(
      SecureKeyManager.signTransaction(txn, OTHER.addr)
    ).rejects.toThrow('Account not found');
  });

  it('throws when no wallet exists', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    const txn = paymentTxn(OWNER.addr);

    await expect(
      SecureKeyManager.signTransaction(txn, OWNER.addr)
    ).rejects.toThrow('No wallet found');
  });
});

// ===========================================================================
// Ledger signing paths (leaf transport mocked; no fabricated keys involved)
// ===========================================================================

describe('SecureKeyManager.signTransaction (Ledger paths)', () => {
  it('routes a direct Ledger account to the Ledger service', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });
    const txn = paymentTxn(LEDGER.addr);
    // The mocked transport stands in for the hardware device; it returns a REAL
    // algosdk-signed blob (signed with the fixture key that models the on-device
    // key), so the passthrough is checked against a genuine Algorand-compatible
    // signed transaction rather than opaque placeholder bytes.
    const ledgerBlob = algosdk.signTransaction(txn, LEDGER.sk).blob;
    mockLedgerSignTransaction.mockResolvedValue({
      signedTransaction: ledgerBlob,
    });

    const result = await SecureKeyManager.signTransaction(txn, LEDGER.addr);

    // The manager forwards the device's signed blob unchanged, and it verifies.
    expect(result).toBe(ledgerBlob);
    assertSignedBy(result, txn, LEDGER.pk, { notSignerPk: OTHER.pk });
    // The exact transaction (not null/stale/altered bytes) is handed to the device.
    expect(mockLedgerSignTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: txn,
        signerAddress: LEDGER.addr,
        derivationIndex: 0,
      })
    );
    // Ledger signing never touches the software secure store.
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });

  it('normalizes an unexpected Ledger failure to a LedgerAccountError', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });
    mockLedgerSignTransaction.mockRejectedValue(new Error('usb glitch'));
    const txn = paymentTxn(LEDGER.addr);

    await expect(
      SecureKeyManager.signTransaction(txn, LEDGER.addr)
    ).rejects.toMatchObject({ name: 'LedgerAccountError' });
  });

  it('rekey-aware: routes to Ledger when the auth account is Ledger-controlled', async () => {
    setWallet([
      watchAccount(REKEYED, 'acc-rekeyed'),
      ledgerAccount(LEDGER, 'acc-ledger'),
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: LEDGER.addr,
    });
    mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });
    const txn = paymentTxn(REKEYED.addr);
    // Real signed blob from the (fixture-keyed) stand-in device.
    const ledgerBlob = algosdk.signTransaction(txn, LEDGER.sk).blob;
    mockLedgerSignTransaction.mockResolvedValue({
      signedTransaction: ledgerBlob,
    });

    const result = await SecureKeyManager.signTransaction(txn, REKEYED.addr);

    expect(result).toBe(ledgerBlob);
    // The blob verifies against the Ledger AUTH key, not the rekeyed sender.
    assertSignedBy(result, txn, LEDGER.pk, {
      notSignerPk: REKEYED.pk,
      authAddr: LEDGER.addr,
    });
    // Signs the exact transaction with the Ledger auth address, never the store.
    expect(mockLedgerSignTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ transaction: txn, signerAddress: LEDGER.addr })
    );
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Abort signal: a cancelled Ledger signing never starts a device connect or a
// device signature after the abort.
// ===========================================================================

describe('SecureKeyManager.signTransaction (Ledger abort signal)', () => {
  const transport = ledgerTransportService as unknown as {
    waitForDevice: jest.Mock;
    connect: jest.Mock;
  };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  const flush = () => new Promise((resolve) => setImmediate(resolve));
  async function until(predicate: () => boolean) {
    for (let i = 0; i < 50 && !predicate(); i += 1) await flush();
    expect(predicate()).toBe(true);
  }

  const discoveredDevice = {
    id: 'device-acc-ledger',
    name: 'Test Ledger',
    type: 'ble',
    connected: false,
    lastSeen: '2024-01-01T00:00:00.000Z',
  };

  function deviceBlob(txn: algosdk.Transaction) {
    mockLedgerSignTransaction.mockResolvedValue({
      signedTransaction: algosdk.signTransaction(txn, LEDGER.sk).blob,
    });
  }

  it('cancels stalled chat signing and clears a late signature', async () => {
    const ledger = ledgerAccount(LEDGER, 'acc-ledger') as LedgerAccountMetadata;
    mockGetConnectedDevice.mockReturnValue({ id: ledger.deviceId });
    const reply = deferred<Uint8Array>();
    mockLedgerSignAuth.mockReturnValueOnce(reply.promise);
    AppLockSignal.setUnlocked(true);
    try {
      const result = SecureKeyManager.signLedgerChatAuth(
        ledger,
        v1,
        undefined,
        'repeat'
      );
      await until(() => mockLedgerSignAuth.mock.calls.length === 1);
      const activity = getLedgerActivity()!;
      activity.cancel();
      await expect(result).rejects.toThrow(/^Signing cancelled$/);
      expect(activity.step).toBe('repeat');
      expect(getLedgerActivity()).toBeNull();
      const late = new Uint8Array(64).fill(7);
      reply.resolve(late);
      await flush();
      expect(late.some(Boolean)).toBe(false);
    } finally {
      AppLockSignal.setUnlocked(false);
    }
  });

  it('abortDuringDiscoveryNeverConnects', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    const txn = paymentTxn(LEDGER.addr);
    deviceBlob(txn);
    const discovery = deferred<typeof discoveredDevice | undefined>();
    transport.waitForDevice.mockReturnValueOnce(discovery.promise);
    const controller = new AbortController();

    const pending = SecureKeyManager.signTransaction(
      txn,
      LEDGER.addr,
      undefined,
      undefined,
      controller.signal
    ).catch((error: unknown) => error);
    await until(() => transport.waitForDevice.mock.calls.length === 1);
    // The discovery wait ends on this signing's own signal.
    expect(transport.waitForDevice).toHaveBeenCalledWith(
      'device-acc-ledger',
      15000,
      expect.any(AbortSignal)
    );
    const active = transport.waitForDevice.mock.calls[0][2];
    expect(active.aborted).toBe(false);
    controller.abort();
    expect(active.aborted).toBe(true);
    discovery.resolve(discoveredDevice);
    const error = await pending;

    expect(transport.connect).not.toHaveBeenCalled();
    expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
    expect((error as Error).message).toBe('Signing cancelled');
    expect(isUserRejection(error)).toBe(true);
  });

  it('abortDuringVerifyAppOnConnectedDeviceNeverSigns', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });
    const txn = paymentTxn(LEDGER.addr);
    deviceBlob(txn);
    const verify = deferred<void>();
    mockLedgerVerifyApp.mockReturnValueOnce(verify.promise);
    const controller = new AbortController();

    const pending = SecureKeyManager.signTransaction(
      txn,
      LEDGER.addr,
      undefined,
      undefined,
      controller.signal
    ).catch((error: unknown) => error);
    await until(() => mockLedgerVerifyApp.mock.calls.length === 1);
    controller.abort();
    const error = await pending;
    verify.resolve();

    expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
    expect((error as Error).message).toBe('Signing cancelled');
    expect(error).not.toBeInstanceOf(LedgerAccountError);
    expect(isUserRejection(error)).toBe(true);
  });

  it('abortDuringVerifyAppOnRekeyedToLedgerRouteNeverSigns', async () => {
    setWallet([
      watchAccount(REKEYED, 'acc-rekeyed'),
      ledgerAccount(LEDGER, 'acc-ledger'),
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: LEDGER.addr,
    });
    mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });
    const txn = paymentTxn(REKEYED.addr);
    deviceBlob(txn);
    const verify = deferred<void>();
    mockLedgerVerifyApp.mockReturnValueOnce(verify.promise);
    const controller = new AbortController();

    const pending = SecureKeyManager.signTransaction(
      txn,
      REKEYED.addr,
      undefined,
      undefined,
      controller.signal
    ).catch((error: unknown) => error);
    await until(() => mockLedgerVerifyApp.mock.calls.length === 1);
    controller.abort();
    const error = await pending;
    verify.resolve();

    expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
    expect((error as Error).message).toBe('Signing cancelled');
    expect(error).not.toBeInstanceOf(LedgerAccountError);
    expect(isUserRejection(error)).toBe(true);
  });

  it('abortDuringConnectSkipsVerifyAndSign', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    const txn = paymentTxn(LEDGER.addr);
    deviceBlob(txn);
    transport.waitForDevice.mockResolvedValueOnce(discoveredDevice);
    let connected = false;
    mockGetConnectedDevice.mockImplementation(() =>
      connected ? { id: 'device-acc-ledger' } : null
    );
    const connect = deferred<void>();
    transport.connect.mockReturnValueOnce(
      connect.promise.then(() => {
        connected = true;
      })
    );
    const controller = new AbortController();

    const pending = SecureKeyManager.signTransaction(
      txn,
      LEDGER.addr,
      undefined,
      undefined,
      controller.signal
    ).catch((error: unknown) => error);
    await until(() => transport.connect.mock.calls.length === 1);
    controller.abort();
    connect.resolve();
    const error = await pending;

    expect(mockUpdateLedgerAccountDevice).not.toHaveBeenCalled();
    expect(mockLedgerVerifyApp).not.toHaveBeenCalled();
    expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
    expect((error as Error).message).toBe('Signing cancelled');
    expect(isUserRejection(error)).toBe(true);
  });

  // The transport rejects a cancelled connect with 'Connection cancelled'; a
  // cancelled signing still surfaces as the cancel on both Ledger routes.
  it.each([
    ['direct', false],
    ['rekeyedToLedger', true],
  ] as const)(
    'connectRejectedAfterAbortSurfacesAsSigningCancelled:%s',
    async (_route, viaRekey) => {
      if (viaRekey) {
        setWallet([
          watchAccount(REKEYED, 'acc-rekeyed'),
          ledgerAccount(LEDGER, 'acc-ledger'),
        ]);
        mockGetAccountRekeyInfo.mockResolvedValue({
          isRekeyed: true,
          authAddress: LEDGER.addr,
        });
      } else {
        setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
      }
      const sender = viaRekey ? REKEYED.addr : LEDGER.addr;
      const txn = paymentTxn(sender);
      deviceBlob(txn);
      transport.waitForDevice.mockResolvedValueOnce(discoveredDevice);
      const connect = deferred<void>();
      transport.connect.mockReturnValueOnce(connect.promise);
      const controller = new AbortController();

      const pending = SecureKeyManager.signTransaction(
        txn,
        sender,
        undefined,
        undefined,
        controller.signal
      ).catch((error: unknown) => error);
      await until(() => transport.connect.mock.calls.length === 1);
      controller.abort();
      connect.reject(new Error('Connection cancelled'));
      const error = await pending;

      expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
      expect((error as Error).message).toBe('Signing cancelled');
      expect(error).not.toBeInstanceOf(LedgerAccountError);
      expect(isUserRejection(error)).toBe(true);
    }
  );

  it('abortDuringConnectCancelsTheConnect', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    const txn = paymentTxn(LEDGER.addr);
    deviceBlob(txn);
    transport.waitForDevice.mockResolvedValueOnce(discoveredDevice);
    const connect = deferred<void>();
    transport.connect.mockReturnValueOnce(connect.promise);
    const controller = new AbortController();

    const pending = SecureKeyManager.signTransaction(
      txn,
      LEDGER.addr,
      undefined,
      undefined,
      controller.signal
    ).catch((error: unknown) => error);
    await until(() => transport.connect.mock.calls.length === 1);
    // The connect runs on this signing's own signal, so the abort ends it.
    expect(transport.connect).toHaveBeenCalledWith(
      'device-acc-ledger',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    const active = transport.connect.mock.calls[0][1].signal;
    expect(active.aborted).toBe(false);
    controller.abort();
    expect(active.aborted).toBe(true);
    connect.reject(new Error('Connection cancelled'));
    const error = await pending;

    expect((error as Error).message).toBe('Signing cancelled');
    expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['direct', false],
    ['rekeyedToLedger', true],
  ] as const)(
    'cancel stops a pending signature before a late device rejection on %s',
    async (_route, viaRekey) => {
      if (viaRekey) {
        setWallet([
          watchAccount(REKEYED, 'acc-rekeyed'),
          ledgerAccount(LEDGER, 'acc-ledger'),
        ]);
        mockGetAccountRekeyInfo.mockResolvedValue({
          isRekeyed: true,
          authAddress: LEDGER.addr,
        });
      } else {
        setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
      }
      mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });
      const sender = viaRekey ? REKEYED.addr : LEDGER.addr;
      const sign = deferred<never>();
      mockLedgerSignTransaction.mockReturnValueOnce(sign.promise);
      const controller = new AbortController();

      const pending = SecureKeyManager.signTransaction(
        paymentTxn(sender),
        sender,
        undefined,
        undefined,
        controller.signal
      ).catch((error: unknown) => error);
      await until(() => mockLedgerSignTransaction.mock.calls.length === 1);
      getLedgerActivity()!.cancel();
      const error = await pending;
      expect(error).not.toBeInstanceOf(LedgerAccountError);
      expect((error as Error).message).toBe('Signing cancelled');
      expect(controller.signal.aborted).toBe(false);
      const rejection = new LedgerUserRejectedError(
        'Transaction rejected on Ledger device'
      );
      sign.reject(rejection);
    }
  );

  it('abortAfterConnectCompletesStillCancelsSigning', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    const txn = paymentTxn(LEDGER.addr);
    deviceBlob(txn);
    transport.waitForDevice.mockResolvedValueOnce(discoveredDevice);
    let connected = false;
    mockGetConnectedDevice.mockImplementation(() =>
      connected ? { id: 'device-acc-ledger' } : null
    );
    transport.connect.mockImplementationOnce(async () => {
      connected = true;
    });
    const verify = deferred<void>();
    mockLedgerVerifyApp.mockReturnValueOnce(verify.promise);
    const controller = new AbortController();

    const pending = SecureKeyManager.signTransaction(
      txn,
      LEDGER.addr,
      undefined,
      undefined,
      controller.signal
    ).catch((error: unknown) => error);
    await until(() => mockLedgerVerifyApp.mock.calls.length === 1);
    controller.abort();
    const error = await pending;
    verify.resolve();

    // The connect had already finished on this signal; the abort then ends
    // the signing before the device signs.
    expect(transport.connect).toHaveBeenCalledTimes(1);
    expect(transport.connect).toHaveBeenCalledWith(
      'device-acc-ledger',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect((error as Error).message).toBe('Signing cancelled');
    expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// TASK-259 — resolveSigningRoute is the SAME resolution signTransaction runs.
//
// The WalletConnect review screen names the account that will actually sign
// each batch entry, and its signing method, by calling this. If it drifted from
// signTransaction, the screen could name one signer while another one signs —
// so these pin the route against the same scenarios asserted above.
// ===========================================================================

describe('SecureKeyManager.resolveSigningRoute', () => {
  it('routes a non-rekeyed standard account to its own software key', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });

    await expect(
      SecureKeyManager.resolveSigningRoute(OWNER.addr)
    ).resolves.toEqual({
      kind: 'software',
      signingAddress: OWNER.addr,
      rekeyedTo: undefined,
    });
  });

  it('routes a rekeyed account to the AUTH account key and reports the rekey', async () => {
    setWallet([
      watchAccount(REKEYED, 'acc-rekeyed'),
      standardAccount(AUTH, 'acc-auth'),
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: AUTH.addr,
    });

    await expect(
      SecureKeyManager.resolveSigningRoute(REKEYED.addr)
    ).resolves.toEqual({
      kind: 'software',
      signingAddress: AUTH.addr,
      rekeyedTo: AUTH.addr,
    });
  });

  it('routes to Ledger when the auth account is Ledger-controlled', async () => {
    setWallet([
      watchAccount(REKEYED, 'acc-rekeyed'),
      ledgerAccount(LEDGER, 'acc-ledger'),
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: LEDGER.addr,
    });

    await expect(
      SecureKeyManager.resolveSigningRoute(REKEYED.addr)
    ).resolves.toMatchObject({
      kind: 'ledger',
      signerAddress: LEDGER.addr,
      viaRekey: true,
      rekeyedTo: LEDGER.addr,
    });
  });

  it('reports unavailable — with the reason signTransaction throws — for an unheld authority', async () => {
    setWallet([watchAccount(REKEYED, 'acc-rekeyed')]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: AUTH.addr,
    });

    const route = await SecureKeyManager.resolveSigningRoute(REKEYED.addr);
    expect(route.kind).toBe('unavailable');

    // The screen shows exactly the message signing would have failed with.
    const txn = paymentTxn(REKEYED.addr);
    await expect(
      SecureKeyManager.signTransaction(txn, REKEYED.addr)
    ).rejects.toThrow(
      route.kind === 'unavailable' ? route.reason : 'unreachable'
    );
  });

  it('reports unavailable for a non-rekeyed watch-only account', async () => {
    setWallet([watchAccount(REKEYED, 'acc-rekeyed')]);
    mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });

    await expect(
      SecureKeyManager.resolveSigningRoute(REKEYED.addr)
    ).resolves.toMatchObject({
      kind: 'unavailable',
      reason: expect.stringMatching(/watch-only/i),
    });
  });

  it('reports unavailable for an address the wallet does not hold', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);

    await expect(
      SecureKeyManager.resolveSigningRoute(OTHER.addr)
    ).resolves.toMatchObject({
      kind: 'unavailable',
      reason: 'Account not found',
    });
  });
});

// ===========================================================================
// Key cleanup — the manager must zero handed-out key material after use
// ===========================================================================

describe('SecureKeyManager key cleanup', () => {
  it('zeroes the private key after a successful signature', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    const txn = paymentTxn(OWNER.addr);

    await SecureKeyManager.signTransaction(txn, OWNER.addr);

    expect(handedOutKeys).toHaveLength(1);
    // The exact buffer the manager signed with is fully zeroed.
    expect(handedOutKeys[0].every((byte) => byte === 0)).toBe(true);
  });

  it('zeroes the private key even when signing throws (finally cleanup)', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    // A null transaction makes the real algosdk.signTransaction throw AFTER the
    // key has been fetched — the finally block must still wipe it.
    await expect(
      SecureKeyManager.signTransaction(null, OWNER.addr)
    ).rejects.toBeDefined();

    expect(handedOutKeys).toHaveLength(1);
    expect(handedOutKeys[0].every((byte) => byte === 0)).toBe(true);
  });

  it('does not leak key or mnemonic material to the console', async () => {
    // A key-derived mnemonic account (empty stored mnemonic) forces the
    // key-retrieval + derivation path, and a rekeyed sender forces the AUTH-key
    // software-signing path — both are exercised alongside the standard path.
    const derivedOnly = standardAccount(OWNER, 'acc-owner');
    (derivedOnly as { mnemonic: string }).mnemonic = '';

    const spies = [
      jest.spyOn(console, 'log').mockImplementation(() => {}),
      jest.spyOn(console, 'warn').mockImplementation(() => {}),
      jest.spyOn(console, 'error').mockImplementation(() => {}),
      jest.spyOn(console, 'info').mockImplementation(() => {}),
      jest.spyOn(console, 'debug').mockImplementation(() => {}),
    ];

    try {
      // Standard software signing.
      setWallet([derivedOnly]);
      await SecureKeyManager.signTransaction(
        paymentTxn(OWNER.addr),
        OWNER.addr
      );
      // Mnemonic derived from a retrieved key (not a cached plaintext phrase).
      await revealMnemonic(OWNER.addr);
      // Error path — failure logging is a classic leak site.
      await expect(
        SecureKeyManager.signTransaction(null, OWNER.addr)
      ).rejects.toBeDefined();

      // Rekeyed software signing with AUTH's key.
      setWallet([
        watchAccount(REKEYED, 'acc-rekeyed'),
        standardAccount(AUTH, 'acc-auth'),
      ]);
      mockGetAccountRekeyInfo.mockResolvedValue({
        isRekeyed: true,
        authAddress: AUTH.addr,
      });
      await SecureKeyManager.signTransaction(
        paymentTxn(REKEYED.addr),
        REKEYED.addr
      );

      // Ledger failure logging path (the manager console.errors the raw error).
      setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
      mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });
      mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });
      mockLedgerSignTransaction.mockRejectedValue(new Error('device fault'));
      await expect(
        SecureKeyManager.signTransaction(paymentTxn(LEDGER.addr), LEDGER.addr)
      ).rejects.toBeDefined();

      // Every plausible serialization of the secret an accidental log could take:
      // hex, base64, decimal-byte arrays (how a Uint8Array/Buffer stringifies),
      // and the full mnemonic — for BOTH the standard and the AUTH signing keys.
      // (Individual mnemonic words are intentionally NOT checked — short BIP39
      // words collide as substrings of ordinary log text.)
      const forbidden = [OWNER, AUTH].flatMap((acct) => [
        acct.mnemonic,
        Buffer.from(acct.sk).toString('hex'),
        Buffer.from(acct.sk.slice(0, 32)).toString('hex'), // seed half
        Buffer.from(acct.sk).toString('base64'),
        Array.from(acct.sk).join(','), // Uint8Array/Buffer decimal serialization
      ]);
      // Recursively surface every string/byte-sequence in the logged args —
      // including keys nested inside objects/arrays — in all encodings, so a
      // structured leak like `console.error({ privateKey })` cannot slip past.
      const loggedParts: string[] = [];
      for (const call of spies.flatMap((s) => s.mock.calls)) {
        for (const arg of call) collectLoggable(arg, loggedParts);
      }
      const logged = loggedParts.join('\n');

      for (const secret of forbidden) {
        // Guard against a degenerate empty needle matching everything.
        expect(secret.length).toBeGreaterThan(0);
        expect(logged.includes(secret)).toBe(false);
      }
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

// ===========================================================================
// getMnemonic — recovery-phrase retrieval + key cleanup
// ===========================================================================

describe('SecureKeyManager.getMnemonic', () => {
  it('rejects a forged capability before reading secret storage', async () => {
    const account = standardAccount(OWNER, 'acc-owner');
    (account as { mnemonic: string }).mnemonic = '';
    setWallet([account]);

    await expect(
      SecureKeyManager.revealMnemonic(OWNER.addr, {
        __brand: 'FreshAuthCapability',
      } as never)
    ).rejects.toMatchObject({ code: 'failed' });
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });

  it('returns the stored mnemonic without touching the secure store', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);

    const mnemonic = await revealMnemonic(OWNER.addr);

    // Boolean equality so a mismatch does not render the mnemonic into CI output.
    expect(mnemonic === OWNER.mnemonic).toBe(true);
    // Round-trips to the real fixture address (Algorand/Pera compatibility).
    expect(addressForMnemonic(mnemonic)).toBe(OWNER.addr);
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });

  it('derives the mnemonic from the stored key and zeroes it when none is cached', async () => {
    const acct = standardAccount(OWNER, 'acc-owner');
    // Simulate a standard account whose plaintext mnemonic is not retained.
    (acct as { mnemonic: string }).mnemonic = '';
    setWallet([acct]);

    const mnemonic = await revealMnemonic(OWNER.addr);

    // Real derivation from the real key (checked via the public address, so no
    // secret is rendered on failure).
    expect(addressForMnemonic(mnemonic)).toBe(OWNER.addr);
    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith('acc-owner');
    // The key buffer used for derivation was wiped afterward.
    expect(handedOutKeys).toHaveLength(1);
    expect(handedOutKeys[0].every((byte) => byte === 0)).toBe(true);
  });

  it.each([true, false])(
    'reads the original REKEYED key (originalOwner: %s) and wipes it',
    async (originalOwner) => {
      const account = {
        ...watchAccount(REKEYED, 'acc-rekeyed'),
        type: AccountType.REKEYED,
        authAddress: AUTH.addr,
        originalOwner,
        // A stale cached phrase must never bypass actual retrieval for REKEYED.
        mnemonic: AUTH.mnemonic,
      };
      keyRegistry.set(account.id, REKEYED.sk);
      setWallet([account, standardAccount(AUTH, 'acc-auth')]);
      const mnemonic = await revealMnemonic(REKEYED.addr);
      expect(addressForMnemonic(mnemonic)).toBe(REKEYED.addr);
      expect(mockSecureGetPrivateKey).toHaveBeenCalledWith(account.id);
      expect(handedOutKeys).toHaveLength(1);
      expect(handedOutKeys[0].every((byte) => byte === 0)).toBe(true);
    }
  );

  // Codex pass A (U2): a valid key that belongs to ANOTHER account must never
  // be shown as this account's phrase.
  it.each([AccountType.REKEYED, AccountType.STANDARD])(
    'refuses (and wipes) a stored key that does not belong to the %s account',
    async (type) => {
      const account =
        type === AccountType.REKEYED
          ? {
              ...watchAccount(REKEYED, 'acc-x'),
              type: AccountType.REKEYED,
              authAddress: AUTH.addr,
            }
          : { ...standardAccount(REKEYED, 'acc-x'), mnemonic: '' };
      setWallet([account]);
      const foreign = Uint8Array.from(AUTH.sk);
      mockSecureGetPrivateKey.mockResolvedValueOnce(foreign);
      await expect(revealMnemonic(REKEYED.addr)).rejects.toThrow(
        'does not match this account'
      );
      expect(foreign.every((byte) => byte === 0)).toBe(true);
    }
  );

  // Codex confirm (U2): the phrase comes from the SEED (first 32 bytes). A key
  // made of a foreign seed + this account's public half must be refused.
  it('refuses a key whose seed is foreign even though its public half matches', async () => {
    setWallet([
      { ...watchAccount(REKEYED, 'acc-x'), type: AccountType.REKEYED },
    ]);
    const spliced = new Uint8Array(64);
    spliced.set(AUTH.sk.slice(0, 32), 0);
    spliced.set(REKEYED.sk.slice(32, 64), 32);
    mockSecureGetPrivateKey.mockResolvedValueOnce(spliced);
    await expect(revealMnemonic(REKEYED.addr)).rejects.toThrow(
      'does not match this account'
    );
    expect(spliced.every((byte) => byte === 0)).toBe(true);
  });

  it('wipes a REKEYED key even when mnemonic derivation fails', async () => {
    setWallet([
      { ...watchAccount(REKEYED, 'acc-rekeyed'), type: AccountType.REKEYED },
    ]);
    const invalidKey = REKEYED.sk.slice(0, 31);
    mockSecureGetPrivateKey.mockResolvedValueOnce(invalidKey);
    await expect(revealMnemonic(REKEYED.addr)).rejects.toThrow(
      'Failed to retrieve recovery phrase'
    );
    expect(invalidKey.every((byte) => byte === 0)).toBe(true);
  });

  it('propagates missing and unavailable REKEYED key errors even for an original owner', async () => {
    setWallet([
      {
        ...watchAccount(REKEYED, 'acc-rekeyed'),
        type: AccountType.REKEYED,
        originalOwner: true,
        mnemonic: AUTH.mnemonic,
      },
    ]);
    await expect(revealMnemonic(REKEYED.addr)).rejects.toThrow(
      'Failed to retrieve recovery phrase: No key stored'
    );
    mockSecureGetPrivateKey.mockRejectedValueOnce(new Error('vault locked'));
    await expect(revealMnemonic(REKEYED.addr)).rejects.toThrow('vault locked');
  });

  it('rejects for account types without a recovery phrase', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);

    await expect(revealMnemonic(LEDGER.addr)).rejects.toThrow(
      'does not have a recovery phrase'
    );
  });

  it('surfaces the store failure when a watch account has no phrase or key', async () => {
    // NOTE: getMnemonic currently PERMITS watch accounts (keyManager.ts has a
    // "TEMPORARY: Allow any account type" branch). A watch entry with neither a
    // stored mnemonic nor a retrievable key therefore reaches the secure store
    // and fails there — it is not rejected up front. This documents the current
    // behavior; see report note about the permissive watch branch.
    setWallet([watchAccount(OTHER, 'acc-watch')]); // no key in the registry
    await expect(revealMnemonic(OTHER.addr)).rejects.toThrow(
      'Failed to retrieve recovery phrase'
    );
    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith('acc-watch');
  });

  it('wraps a missing account in a descriptive error', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);

    await expect(revealMnemonic(OTHER.addr)).rejects.toThrow(
      'Failed to retrieve recovery phrase: Account not found'
    );
  });
});

// ===========================================================================
// getSigningInfo — non-signing rekey resolution surface
// ===========================================================================

describe('SecureKeyManager.getSigningInfo', () => {
  const networkId = NetworkId.VOI_MAINNET;
  it('reports a standard account as directly signable', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);

    const info = await SecureKeyManager.getSigningInfo(OWNER.addr, networkId);

    expect(info).toMatchObject({
      canSign: true,
      signingAddress: OWNER.addr,
      signingAccountId: 'acc-owner',
      isRekeyed: false,
    });
  });

  it('ignores stale REKEYED authority on the request network', async () => {
    const rekeyed = {
      id: 'acc-rekeyed',
      address: REKEYED.addr,
      publicKey: Buffer.from(REKEYED.pk).toString('hex'),
      type: AccountType.REKEYED,
      authAddress: OTHER.addr,
      canSign: false,
      isHidden: false,
      createdAt: '2024-01-01T00:00:00.000Z',
      lastUsed: '2024-01-01T00:00:00.000Z',
    };
    setWallet([rekeyed, standardAccount(AUTH, 'acc-auth')]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: AUTH.addr,
    });

    const info = await SecureKeyManager.getSigningInfo(REKEYED.addr, networkId);

    expect(info).toMatchObject({
      canSign: true,
      signingAddress: AUTH.addr,
      signingAccountId: 'acc-auth',
      isRekeyed: true,
      authAddress: AUTH.addr,
    });
    expect(
      await SimplifiedKeyManager.getSigningInfo(REKEYED.addr, networkId)
    ).toEqual({ ...info, requiresLedger: false });
    expect(
      await SimplifiedKeyManager.validateSigningCapability(
        [REKEYED.addr],
        networkId
      )
    ).toMatchObject({ canSign: true });
    expect(
      await SimplifiedKeyManager.getSigningAccounts(networkId)
    ).toMatchObject([{ canSign: true }, { canSign: true }]);
    expect(mockGetAccountRekeyInfo).toHaveBeenCalledWith(REKEYED.addr, true);
  });

  // TASK-396 U2a bug-hunter P2: a REKEYED record from ANOTHER network's rekey
  // keeps its original key; unrekeyed on the request network, that key signs.
  it.each([
    [true, true],
    [false, false],
  ])(
    'a REKEYED record unrekeyed on the request network signs with its retained key (key present: %s)',
    async (present, canSign) => {
      const rekeyed = {
        id: 'acc-rekeyed',
        address: REKEYED.addr,
        publicKey: Buffer.from(REKEYED.pk).toString('hex'),
        type: AccountType.REKEYED,
        authAddress: AUTH.addr,
        canSign: true,
        isHidden: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        lastUsed: '2024-01-01T00:00:00.000Z',
      };
      setWallet([rekeyed, standardAccount(AUTH, 'acc-auth')]);
      mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });
      mockProbeSecretPresence.mockResolvedValue(present);

      const info = await SecureKeyManager.getSigningInfo(
        REKEYED.addr,
        networkId
      );

      expect(info.canSign).toBe(canSign);
      expect(info.isRekeyed).toBe(false);
      expect(info.signingAddress).toBe(REKEYED.addr);
      expect(mockProbeSecretPresence).toHaveBeenCalledWith('acc-rekeyed');
    }
  );

  it('a failing key probe for that REKEYED record propagates (fail closed)', async () => {
    setWallet([
      {
        id: 'acc-rekeyed',
        address: REKEYED.addr,
        publicKey: Buffer.from(REKEYED.pk).toString('hex'),
        type: AccountType.REKEYED,
        authAddress: AUTH.addr,
        canSign: true,
        isHidden: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        lastUsed: '2024-01-01T00:00:00.000Z',
      },
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });
    mockProbeSecretPresence.mockRejectedValue(new Error('keychain'));

    // Since TASK-425 U3 the strict rekey state probes the same record first
    // and rejects there; either rejection fails closed.
    await expect(
      SecureKeyManager.getSigningInfo(REKEYED.addr, networkId)
    ).rejects.toThrow(/keychain|Signer custody unavailable/);
  });

  it('propagates strict fetch failure for every signing preflight reader', async () => {
    const networkId = NetworkId.ALGORAND_MAINNET;
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    mockGetAccountRekeyInfo.mockRejectedValue(new Error('offline'));
    for (const read of [
      () => SecureKeyManager.getSigningInfo(OWNER.addr, networkId),
      () => SimplifiedKeyManager.getSigningInfo(OWNER.addr, networkId),
      () =>
        SimplifiedKeyManager.validateSigningCapability([OWNER.addr], networkId),
      () => SimplifiedKeyManager.getSigningAccounts(networkId),
    ])
      await expect(read()).rejects.toThrow('offline');
    expect(mockNetworkGetInstance).toHaveBeenCalledWith(networkId);
  });

  it('reports a Ledger account as signable (connection deferred)', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);

    const info = await SecureKeyManager.getSigningInfo(LEDGER.addr, networkId);

    expect(info).toMatchObject({
      canSign: true,
      signingAddress: LEDGER.addr,
      signingAccountId: 'acc-ledger',
      isRekeyed: false,
    });
  });

  it('reports a watch account rekeyed to a standard signer we hold as signable', async () => {
    setWallet([
      watchAccount(REKEYED, 'acc-watch'),
      standardAccount(AUTH, 'acc-auth'),
    ]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: AUTH.addr,
    });

    const info = await SecureKeyManager.getSigningInfo(REKEYED.addr, networkId);

    expect(info).toMatchObject({
      canSign: true,
      signingAddress: AUTH.addr,
      signingAccountId: 'acc-auth',
      isRekeyed: true,
      authAddress: AUTH.addr,
    });
    // Rekey state was resolved on the caller-specified network.
    expect(mockNetworkGetInstance).toHaveBeenCalledWith(networkId);
  });

  it('reports a watch account rekeyed to a signer we do NOT hold as not signable', async () => {
    setWallet([watchAccount(REKEYED, 'acc-watch')]);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: OTHER.addr, // signer absent from the wallet
    });

    const info = await SecureKeyManager.getSigningInfo(REKEYED.addr, networkId);

    expect(info).toMatchObject({
      canSign: false,
      signingAddress: OTHER.addr,
      isRekeyed: true,
      authAddress: OTHER.addr,
    });
  });

  it('reports a watch account with no rekey as not signable', async () => {
    setWallet([watchAccount(REKEYED, 'acc-watch')]);
    mockGetAccountRekeyInfo.mockResolvedValue({ isRekeyed: false });

    const info = await SecureKeyManager.getSigningInfo(REKEYED.addr, networkId);

    expect(info).toMatchObject({ canSign: false, isRekeyed: false });
  });

  it('returns a safe non-signable result when no wallet exists', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);

    const info = await SecureKeyManager.getSigningInfo(OWNER.addr, networkId);

    expect(info).toMatchObject({
      canSign: false,
      signingAddress: OWNER.addr,
      isRekeyed: false,
    });
  });
});

// ===========================================================================
// hasEncryptedMnemonic — wallet presence probe
// ===========================================================================

describe('SecureKeyManager.hasEncryptedMnemonic', () => {
  it('is true when the wallet has at least one account', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    await expect(SecureKeyManager.hasEncryptedMnemonic()).resolves.toBe(true);
  });

  it('is false when there is no wallet', async () => {
    mockGetCurrentWallet.mockResolvedValue(null);
    await expect(SecureKeyManager.hasEncryptedMnemonic()).resolves.toBe(false);
  });

  it('is false when the wallet has no accounts', async () => {
    setWallet([]);
    await expect(SecureKeyManager.hasEncryptedMnemonic()).resolves.toBe(false);
  });
});

describe('SecureKeyManager — retained REKEYED key as a rekey authority (TASK-425 U3)', () => {
  const networkId = NetworkId.VOI_MAINNET;
  // AUTH's own key is retained, but its record stays REKEYED (after U4, an
  // undone rekey no longer converts it back to STANDARD).
  const retainedAuth = () => ({
    ...standardAccount(AUTH, 'acc-auth'),
    type: AccountType.REKEYED,
  });

  beforeEach(() => {
    mockProbeSecretPresence.mockReset();
    mockProbeSecretPresence.mockResolvedValue(false);
    mockGetAccountRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: AUTH.addr,
    });
  });

  it('signs with the retained auth key when its secret is present (verifies)', async () => {
    setWallet([watchAccount(REKEYED, 'acc-rekeyed'), retainedAuth()]);
    mockProbeSecretPresence.mockImplementation(
      async (id: unknown) => id === 'acc-auth'
    );
    const txn = paymentTxn(REKEYED.addr);

    const blob = await SecureKeyManager.signTransaction(txn, REKEYED.addr);

    assertSignedBy(blob, txn, AUTH.pk, {
      notSignerPk: REKEYED.pk,
      authAddr: AUTH.addr,
    });
    expect(mockSecureGetPrivateKey).toHaveBeenCalledWith('acc-auth', undefined);
  });

  it('reports unavailable when the retained auth record has no secret', async () => {
    setWallet([watchAccount(REKEYED, 'acc-rekeyed'), retainedAuth()]);
    mockProbeSecretPresence.mockResolvedValue(false);

    const route = await SecureKeyManager.resolveSigningRoute(REKEYED.addr);

    expect(route.kind).toBe('unavailable');
    expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
  });

  it('fails closed when the auth key probe errors', async () => {
    setWallet([watchAccount(REKEYED, 'acc-rekeyed'), retainedAuth()]);
    mockProbeSecretPresence.mockRejectedValue(new Error('keychain busy'));

    const route = await SecureKeyManager.resolveSigningRoute(REKEYED.addr);

    expect(route.kind).toBe('unavailable');
  });

  it('getSigningInfo reports the retained auth key as the signer', async () => {
    setWallet([watchAccount(REKEYED, 'acc-watch'), retainedAuth()]);
    mockProbeSecretPresence.mockImplementation(
      async (id: unknown) => id === 'acc-auth'
    );

    const info = await SecureKeyManager.getSigningInfo(REKEYED.addr, networkId);

    expect(info).toMatchObject({
      canSign: true,
      signingAddress: AUTH.addr,
      signingAccountId: 'acc-auth',
      isRekeyed: true,
    });
  });

  it('getSigningInfo propagates a failing auth key probe (fail closed)', async () => {
    setWallet([watchAccount(REKEYED, 'acc-watch'), retainedAuth()]);
    mockProbeSecretPresence.mockRejectedValue(new Error('keychain busy'));

    await expect(
      SecureKeyManager.getSigningInfo(REKEYED.addr, networkId)
    ).rejects.toThrow('Signer custody unavailable');
  });

  it('getSigningInfo names no signer when the retained auth record has no secret', async () => {
    setWallet([watchAccount(REKEYED, 'acc-watch'), retainedAuth()]);
    mockProbeSecretPresence.mockResolvedValue(false);

    const info = await SecureKeyManager.getSigningInfo(REKEYED.addr, networkId);

    expect(info.canSign).toBe(false);
    expect(info.signingAccountId).toBeUndefined();
  });
});

// ===========================================================================
// TASK-439 — never sign a permanent non-participation keyreg
// ===========================================================================

describe('SecureKeyManager.signTransaction refuses nonpart=true keyregs (TASK-439)', () => {
  const nonpart = (sender: string) =>
    algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
      sender,
      suggestedParams: SUGGESTED_PARAMS,
      nonParticipation: true,
    });

  it.each([
    ['a Transaction', (txn: algosdk.Transaction) => txn],
    [
      'unsigned bytes',
      (txn: algosdk.Transaction) => algosdk.encodeUnsignedTransaction(txn),
    ],
  ])(
    'refuses %s for a software account before loading the key',
    async (_name, as) => {
      setWallet([standardAccount(OWNER, 'acc-owner')]);

      await expect(
        SecureKeyManager.signTransaction(as(nonpart(OWNER.addr)), OWNER.addr)
      ).rejects.toThrow(PermanentNonParticipationError);
      expect(mockSecureGetPrivateKey).not.toHaveBeenCalled();
    }
  );

  it('refuses for a Ledger account before the device is used', async () => {
    setWallet([ledgerAccount(LEDGER, 'acc-ledger')]);
    mockGetConnectedDevice.mockReturnValue({ id: 'device-acc-ledger' });

    await expect(
      SecureKeyManager.signTransaction(nonpart(LEDGER.addr), LEDGER.addr)
    ).rejects.toThrow(PermanentNonParticipationError);
    expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
  });

  it('still signs a plain offline keyreg (no false positive)', async () => {
    setWallet([standardAccount(OWNER, 'acc-owner')]);
    const offline = algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject(
      { sender: OWNER.addr, suggestedParams: SUGGESTED_PARAMS }
    );

    const blob = await SecureKeyManager.signTransaction(offline, OWNER.addr);

    assertSignedBy(blob, offline, OWNER.pk, { notSignerPk: OTHER.pk });
  });
});
