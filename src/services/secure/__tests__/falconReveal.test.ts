// The recovery phrase of a post-quantum account is the 25-word encoding of the
// 32 bytes in its slot, shown only when those bytes derive the record's own
// address. A key of the wrong length, another account's entropy, or a device
// without Falcon support never produces a phrase.
//
// SECURITY NOTE: throwaway keys only; nothing is logged.

const mockGetCurrentWallet = jest.fn();
const mockGetPrivateKey = jest.fn();

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
  },
}));
jest.mock('../AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
  },
}));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/store/walletStore', () => ({ getRekeyStateStrict: jest.fn() }));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));

import algosdk from 'algosdk';
import { SecureKeyManager } from '../keyManager';
import {
  registerFreshAuthPrompter,
  withFreshAuth,
  type FreshAuthReason,
} from '../freshAuth';
import { deriveFalcon, falconSelfTestHooks } from '../falcon/falconKeys';
import { runFalconSelfTest } from '../falcon/selfTest';
import { AccountType } from '@/types/wallet';

function falconAccount() {
  const entropy = algosdk.generateAccount().sk.slice(0, 32);
  const d = deriveFalcon(entropy);
  return {
    entropy,
    record: {
      id: `pq-${d.address.slice(0, 6)}`,
      address: d.address,
      publicKey: '',
      type: AccountType.FALCON,
      scheme: 'f1',
      salt: d.salt,
      isHidden: false,
      createdAt: '',
      lastUsed: '',
    },
  };
}

function withWallet(...accounts: unknown[]) {
  mockGetCurrentWallet.mockResolvedValue({ accounts });
}

const reveal = (address: string) =>
  withFreshAuth('reveal_recovery_phrase', (cap) =>
    SecureKeyManager.revealMnemonic(address, cap)
  );

const revealForRecord = (record: {
  id: string;
  address: string;
  type: AccountType;
}) =>
  withFreshAuth('export_backup' as FreshAuthReason, (cap) =>
    SecureKeyManager.revealMnemonicForRecord(record, cap, 'export_backup')
  );

let unregister: () => void;

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
  unregister = registerFreshAuthPrompter(async () => true);
});

afterAll(() => unregister());

beforeEach(() => {
  mockGetCurrentWallet.mockReset();
  mockGetPrivateKey.mockReset();
});

afterEach(() => {
  falconSelfTestHooks.record(true);
});

describe('revealing a post-quantum phrase', () => {
  it('reveal returns the 25 words of the entropy', async () => {
    const a = falconAccount();
    withWallet(a.record);
    const stored = Uint8Array.from(a.entropy);
    mockGetPrivateKey.mockResolvedValue(stored);

    const phrase = await reveal(a.record.address);
    expect(phrase.split(' ')).toHaveLength(25);
    expect(phrase).toBe(algosdk.mnemonicFromSeed(a.entropy));
    expect(stored.every((b) => b === 0)).toBe(true);
  });

  it('the backup reveal returns the post-quantum phrase', async () => {
    const a = falconAccount();
    const stored = Uint8Array.from(a.entropy);
    mockGetPrivateKey.mockResolvedValue(stored);

    await expect(revealForRecord(a.record)).resolves.toBe(
      algosdk.mnemonicFromSeed(a.entropy)
    );
    expect(mockGetPrivateKey).toHaveBeenCalledWith(a.record.id);
    expect(stored.every((b) => b === 0)).toBe(true);
  });

  it("refuses another account's entropy, in both reveals", async () => {
    const a = falconAccount();
    const b = falconAccount();
    withWallet(a.record);
    mockGetPrivateKey.mockImplementation(async () =>
      Uint8Array.from(b.entropy)
    );

    await expect(reveal(a.record.address)).rejects.toThrow(
      /does not match this account/
    );
    await expect(revealForRecord(a.record)).rejects.toThrow(
      /does not match this account/
    );
  });

  it('refuses a 64-byte key stored for a post-quantum record', async () => {
    const a = falconAccount();
    withWallet(a.record);
    mockGetPrivateKey.mockImplementation(async () =>
      Uint8Array.from(algosdk.generateAccount().sk)
    );

    await expect(reveal(a.record.address)).rejects.toThrow(
      /does not match this account/
    );
    await expect(revealForRecord(a.record)).rejects.toThrow(
      /does not match this account/
    );
  });

  it('refuses without Falcon support and reads no key', async () => {
    const a = falconAccount();
    withWallet(a.record);
    falconSelfTestHooks.record(false);

    await expect(reveal(a.record.address)).rejects.toThrow(
      /can't use post-quantum accounts/
    );
    await expect(revealForRecord(a.record)).rejects.toThrow(
      /can't use post-quantum accounts/
    );
    expect(mockGetPrivateKey).not.toHaveBeenCalled();
  });

  it('a standard record still reveals its ed25519 phrase', async () => {
    const kp = algosdk.generateAccount();
    const record = {
      id: 'std-1',
      address: kp.addr.toString(),
      type: AccountType.STANDARD,
    };
    mockGetPrivateKey.mockResolvedValue(Uint8Array.from(kp.sk));
    await expect(revealForRecord(record)).resolves.toBe(
      algosdk.secretKeyToMnemonic(kp.sk)
    );
  });
});
