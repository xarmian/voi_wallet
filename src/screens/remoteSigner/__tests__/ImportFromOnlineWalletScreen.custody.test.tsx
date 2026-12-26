/**
 * TASK-970: the signer confirms an import only for a key it has stored and can
 * read back. The code this screen shows is put through the online wallet's own
 * check of a confirmation.
 *
 * Storage, the wallet service, the key QR format, signing and verification are
 * the real ones, over an in-memory device store.
 *
 * SECURITY NOTE: every key is a throwaway account generated at runtime.
 */
import React from 'react';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import { act, fireEvent, render } from '@testing-library/react-native';
import {
  AccountDeletionPreconditionError,
  AccountType,
  type AccountMetadata,
} from '@/types/wallet';

const mockSecure = new Map<string, string>();
const mockPlain = new Map<string, string>();
let mockFailRead: (key: string) => boolean = () => false;
let mockScanned = '';
let mockShownPayload: string | null = null;
/** Every key the screen itself checks: the scanned one and the read-back one. */
const mockCheckedKeys: Uint8Array[] = [];

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => {
    if (mockFailRead(key)) throw new Error('keychain unavailable');
    return mockSecure.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    mockSecure.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    mockSecure.delete(key);
  },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => {
      if (mockFailRead(key)) throw new Error('storage unavailable');
      return mockPlain.get(key) ?? null;
    },
    setItem: async (key: string, value: string) => {
      mockPlain.set(key, value);
    },
    removeItem: async (key: string) => {
      mockPlain.delete(key);
    },
    getAllKeys: async () => [...mockPlain.keys()],
    multiGet: async (keys: string[]) =>
      keys.map((key) => [key, mockPlain.get(key) ?? null]),
    multiRemove: async (keys: string[]) =>
      keys.forEach((key) => mockPlain.delete(key)),
  },
}));
jest.mock('expo-crypto', () => {
  const node = jest.requireActual('crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex' },
    randomUUID: () => node.randomUUID(),
    getRandomBytes: (n: number) => Uint8Array.from(node.randomBytes(n)),
    getRandomBytesAsync: async (n: number) =>
      Uint8Array.from(node.randomBytes(n)),
    digestStringAsync: async (_algorithm: string, input: string) =>
      node.createHash('sha256').update(input).digest('hex'),
  };
});
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    on: () => () => {},
    off: () => {},
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {},
  LedgerAlgorandService: {},
}));
jest.mock('@/utils/keyIdentity', () => {
  const actual = jest.requireActual('@/utils/keyIdentity');
  return {
    ...actual,
    keyBelongsToAddress: (key: Uint8Array, address: string) => {
      mockCheckedKeys.push(key);
      return actual.keyBelongsToAddress(key, address);
    },
  };
});
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
}));
const mockRefresh = jest.fn();
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ refresh: mockRefresh }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/components/remoteSigner/AnimatedQRScanner', () => {
  const { Button } = require('react-native');
  return {
    AnimatedQRScanner: ({ onScan }: { onScan: (data: string) => void }) => (
      <Button title="Fake scan" onPress={() => onScan(mockScanned)} />
    ),
  };
});
jest.mock('@/components/remoteSigner/AnimatedQRCode', () => ({
  AnimatedQRCode: ({ data }: { data: string }) => {
    mockShownPayload = data;
    return null;
  },
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  initialWindowMetrics: null,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

import ImportFromOnlineWalletScreen from '../ImportFromOnlineWalletScreen';
import { RemoteSignerService } from '@/services/remoteSigner';
import { AccountSecureStorage } from '@/services/secure';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';
import { getNetworkConfig } from '@/services/network/config';
import { generateArc0300AccountExportUri } from '@/utils/arc0300';
import { verifyAirgapTransferConfirmation } from '@/utils/signatureVerification';

const WALLET_KEY = 'voi_wallet_metadata';
const CANT_TAKE_KEY =
  "This device already has this account in a way that can't take the key, so nothing was changed. The key is still on your online wallet.";
const NOT_HERE_YET =
  "This account isn't on this device yet. The key is still on your online wallet. Please scan the code again.";
const NOT_READ_BACK =
  "This device couldn't read the key back, so the transfer isn't confirmed. The key is still on your online wallet. Please scan the code again.";
const COULD_NOT_CHECK =
  "This device couldn't check its accounts, so nothing was changed. The key is still on your online wallet. Please try again.";
const SET_PIN_FIRST =
  'Set a PIN first. Add or import an account on this device to set one.';

const { WATCH, REMOTE_SIGNER, LEDGER, REKEYED, STANDARD, FALCON } = AccountType;

let account: algosdk.Account;
let address: string;

const record = (
  id: string,
  type: AccountType,
  extra: Partial<AccountMetadata> = {}
) =>
  ({
    id,
    address,
    type,
    label: `Label ${id}`,
    color: '#000000',
    publicKey: '',
    isHidden: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsed: '2026-01-01T00:00:00.000Z',
    ...extra,
  }) as AccountMetadata;

function seedWallet(...accounts: AccountMetadata[]) {
  mockPlain.set(
    WALLET_KEY,
    JSON.stringify({
      id: 'signer',
      version: '2.0',
      createdAt: '2026-01-01T00:00:00.000Z',
      activeAccountId: accounts[0]?.id ?? '',
      accounts,
    })
  );
}

const storeKey = (id: string, key: Uint8Array = account.sk) =>
  AccountSecureStorage.storeAccount(record(id, STANDARD), Uint8Array.from(key));

const storedAccounts = (): AccountMetadata[] =>
  JSON.parse(mockPlain.get(WALLET_KEY) ?? '{"accounts":[]}').accounts;

const deviceContents = () => ({
  wallet: mockPlain.get(WALLET_KEY),
  secrets: [...mockSecure].sort(),
});

/** The key under an account's id, read from the store and not from a cache. */
async function holdsTheKey(id: string): Promise<boolean> {
  const slot = await AccountSecureStorage.inspectSecretSlot(
    id,
    address,
    'ed25519'
  );
  return slot.state === 'key-matches';
}

/** What the online wallet decides from the code on this screen. */
function confirmationPasses(): boolean {
  if (!mockShownPayload) return false;
  const response = RemoteSignerService.decodePayload(mockShownPayload);
  const [signed] = RemoteSignerService.extractSignedTransactions(
    response as never
  );
  return verifyAirgapTransferConfirmation(
    Buffer.from(signed).toString('base64'),
    {
      expectedSignerAddress: address,
      expectedGenesisHashBase64: getNetworkConfig('voi-mainnet' as never)
        .genesisHash,
    }
  ).valid;
}

type Screen = Awaited<ReturnType<typeof render>>;
async function scanOn(screen: Screen) {
  await fireEvent.press(screen.getByText('Start Scanning'));
  await act(async () => {
    fireEvent.press(await screen.findByText('Fake scan'));
  });
}
async function scan() {
  const screen = await render(<ImportFromOnlineWalletScreen />);
  await scanOn(screen);
  return screen;
}

async function expectConfirmed(screen: Screen) {
  expect(
    await screen.findByText('Account imported successfully!')
  ).toBeTruthy();
  expect(confirmationPasses()).toBe(true);
  const holders = await Promise.all(
    storedAccounts()
      .filter((a) => a.address === address)
      .map((a) => holdsTheKey(a.id))
  );
  expect(holders).toContain(true);
}

async function expectRefused(screen: Screen, message: string) {
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.queryByText('Account imported successfully!')).toBeNull();
  expect(mockShownPayload).toBeNull();
}

let importAccount: jest.SpyInstance;
let deleteAccount: jest.SpyInstance;
let readKey: jest.SpyInstance;
let hasPin: jest.SpyInstance;

beforeEach(() => {
  mockSecure.clear();
  mockPlain.clear();
  mockFailRead = () => false;
  mockShownPayload = null;
  mockCheckedKeys.length = 0;
  mockRefresh.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  AccountSecureStorage.clearPrivateKeyCache();
  account = algosdk.generateAccount();
  address = account.addr.toString();
  mockScanned = generateArc0300AccountExportUri({
    privateKeyBytes: account.sk,
    name: 'Airgap',
  });
  hasPin = jest.spyOn(AccountSecureStorage, 'hasPin').mockResolvedValue(true);
  // An unlocked device, as this screen always runs on one.
  SessionKeyVault.set('fixture', 'pin');
  importAccount = jest.spyOn(
    MultiAccountWalletService,
    'importStandardAccount'
  );
  deleteAccount = jest.spyOn(MultiAccountWalletService, 'deleteAccount');
  readKey = jest.spyOn(AccountSecureStorage, 'getPrivateKey');
});

afterEach(() => {
  SessionKeyVault.clear();
  jest.restoreAllMocks();
});

describe('ImportFromOnlineWalletScreen, key custody (TASK-970)', () => {
  it('no record: stores the key, then confirms', async () => {
    seedWallet();
    const screen = await scan();
    await expectConfirmed(screen);
    expect(storedAccounts()).toEqual([
      expect.objectContaining({ type: STANDARD, label: 'Airgap', address }),
    ]);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it.each([WATCH, REMOTE_SIGNER])(
    'a %s record is replaced: the key is stored before the confirmation',
    async (type) => {
      seedWallet(record('old', type));
      const screen = await scan();
      await expectConfirmed(screen);
      expect(deleteAccount).toHaveBeenCalledWith('old', {
        address,
        type,
        keyless: true,
      });
      expect(storedAccounts()).toEqual([
        expect.objectContaining({ type: STANDARD, label: 'Label old' }),
      ]);
    }
  );

  it('watch and airgap records together are both replaced by one account', async () => {
    seedWallet(record('a', WATCH), record('b', REMOTE_SIGNER));
    const screen = await scan();
    await expectConfirmed(screen);
    expect(storedAccounts()).toEqual([
      expect.objectContaining({ type: STANDARD, label: 'Label a' }),
    ]);
  });

  it.each([
    ['hidden', true],
    ['shown', false],
  ])('a %s record stays that way', async (_name, isHidden) => {
    seedWallet(record('old', WATCH, { isHidden }));
    const screen = await scan();
    await expectConfirmed(screen);
    expect(storedAccounts()[0]).toMatchObject({ type: STANDARD, isHidden });
  });

  it('a record with no label takes the name in the code', async () => {
    seedWallet(record('old', WATCH, { label: undefined }));
    await expectConfirmed(await scan());
    expect(storedAccounts()[0].label).toBe('Airgap');
  });

  it.each([STANDARD, REKEYED])(
    'a %s record that holds the key is confirmed and nothing is written',
    async (type) => {
      seedWallet(record('mine', type));
      await storeKey('mine');
      const before = deviceContents();
      const screen = await scan();
      await expectConfirmed(screen);
      expect(deviceContents()).toEqual(before);
      expect(importAccount).not.toHaveBeenCalled();
      expect(deleteAccount).not.toHaveBeenCalled();
    }
  );

  it.each([WATCH, REKEYED, STANDARD, LEDGER])(
    'finds the record with the key behind a %s record without it',
    async (type) => {
      seedWallet(record('first', type), record('mine', STANDARD));
      await storeKey('mine');
      const before = deviceContents();
      const screen = await scan();
      await expectConfirmed(screen);
      expect(readKey).toHaveBeenCalledWith('mine');
      expect(deviceContents()).toEqual(before);
    }
  );

  it.each<[string, AccountType[], () => Promise<void> | void]>([
    ['a Ledger record', [LEDGER], () => {}],
    ['a rekeyed record without its key', [REKEYED], () => {}],
    ['a standard record without its key', [STANDARD], () => {}],
    [
      'a standard record with an unreadable key',
      [STANDARD],
      () => void mockSecure.set('voi_account_secret_r0', 'not a key'),
    ],
    [
      "a standard record with another account's key",
      [STANDARD],
      () => storeKey('r0', algosdk.generateAccount().sk),
    ],
    ['a post-quantum record', [FALCON], () => {}],
    ['a watch and a Ledger record', [WATCH, LEDGER], () => {}],
    ['a watch and a rekeyed record', [WATCH, REKEYED], () => {}],
    ['a watch record with a key in its slot', [WATCH], () => storeKey('r0')],
    [
      'two records, one with a key in its slot',
      [WATCH, REMOTE_SIGNER],
      () => storeKey('r1'),
    ],
  ])(
    '%s: changes nothing and confirms nothing',
    async (_name, types, setup) => {
      seedWallet(...types.map((type, i) => record(`r${i}`, type)));
      await setup();
      const before = deviceContents();
      const screen = await scan();
      await expectRefused(screen, CANT_TAKE_KEY);
      expect(deviceContents()).toEqual(before);
      expect(importAccount).not.toHaveBeenCalled();
      expect(deleteAccount).not.toHaveBeenCalled();
    }
  );

  it('no PIN at scan time: the old record stays', async () => {
    seedWallet(record('old', WATCH));
    const before = deviceContents();
    const screen = await render(<ImportFromOnlineWalletScreen />);
    await fireEvent.press(screen.getByText('Start Scanning'));
    hasPin.mockResolvedValue(false);
    await act(async () => {
      fireEvent.press(await screen.findByText('Fake scan'));
    });
    await expectRefused(screen, SET_PIN_FIRST);
    expect(deviceContents()).toEqual(before);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it.each([
    ['with a watch record', true],
    ['with no record', false],
  ])(
    'a scanned key whose two halves differ changes nothing, %s',
    async (_name, watched) => {
      seedWallet(...(watched ? [record('old', WATCH)] : []));
      const mixed = Uint8Array.from(algosdk.generateAccount().sk);
      mixed.set(account.sk.slice(32), 32);
      mockScanned = generateArc0300AccountExportUri({ privateKeyBytes: mixed });
      const before = deviceContents();
      const screen = await scan();
      await expectRefused(
        screen,
        "The key in this code isn't complete, so nothing was changed. The key is still on your online wallet."
      );
      expect(deviceContents()).toEqual(before);
      expect(importAccount).not.toHaveBeenCalled();
      expect(deleteAccount).not.toHaveBeenCalled();
    }
  );

  it('a save that reports success but does not read back is not confirmed', async () => {
    seedWallet(record('old', WATCH));
    importAccount.mockRestore();
    const real = MultiAccountWalletService.importStandardAccount.bind(
      MultiAccountWalletService
    );
    jest
      .spyOn(MultiAccountWalletService, 'importStandardAccount')
      .mockImplementation(async (request) => {
        const saved = await real(request);
        mockSecure.delete(`voi_account_secret_${saved.id}`);
        return saved;
      });
    await expectRefused(await scan(), NOT_READ_BACK);
  });

  it('a cached key does not stand in for a stored one', async () => {
    seedWallet(record('mine', STANDARD));
    await storeKey('mine');
    await AccountSecureStorage.getPrivateKey('mine');
    mockSecure.delete('voi_account_secret_mine');
    readKey.mockClear();
    await expectRefused(await scan(), CANT_TAKE_KEY);
    expect(readKey).not.toHaveBeenCalled();
  });

  it.each([
    ['its slot', 'voi_account_secret_r0'],
    ['the account list', WALLET_KEY],
  ])('a failed read of %s changes nothing', async (_name, key) => {
    seedWallet(record('r0', STANDARD));
    await storeKey('r0');
    const before = deviceContents();
    mockFailRead = (read) => read === key;
    const screen = await scan();
    await expectRefused(screen, COULD_NOT_CHECK);
    expect(deviceContents()).toEqual(before);
    expect(importAccount).not.toHaveBeenCalled();
  });

  it('a failed read after the save is not confirmed', async () => {
    seedWallet();
    mockFailRead = (key) =>
      key.startsWith('voi_account_secret_') &&
      mockRefresh.mock.calls.length > 0;
    await expectRefused(await scan(), NOT_READ_BACK);
  });

  it('a key that appears just before the delete stays', async () => {
    seedWallet(record('old', WATCH));
    await storeKey('old');
    const { secrets } = deviceContents();
    jest
      .spyOn(AccountSecureStorage, 'probeSecretPresenceStrict')
      .mockResolvedValueOnce(false);
    await expectRefused(await scan(), CANT_TAKE_KEY);
    await expect(deleteAccount.mock.results[0].value).rejects.toBeInstanceOf(
      AccountDeletionPreconditionError
    );
    expect(deviceContents().secrets).toEqual(secrets);
    expect(storedAccounts()).toEqual([
      expect.objectContaining({ id: 'old', type: WATCH, label: 'Label old' }),
    ]);
    expect(importAccount).not.toHaveBeenCalled();
  });

  it('an import that stops after the delete says so, and a second scan works', async () => {
    seedWallet(record('old', WATCH));
    importAccount.mockRejectedValueOnce(new Error('storage full'));
    const screen = await scan();
    await expectRefused(screen, NOT_HERE_YET);
    expect(storedAccounts()).toEqual([]);
    expect(mockRefresh).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByText('Try Again'));
    await scanOn(screen);
    await expectConfirmed(screen);
  });

  it('signs with the key read back from storage', async () => {
    seedWallet();
    const sign = jest.spyOn(algosdk.Transaction.prototype, 'signTxn');
    await expectConfirmed(await scan());
    expect(readKey).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign.mock.calls[0][0]).toBe(await readKey.mock.results[0].value);
  });

  it.each([
    ['success', () => {}, 'Account imported successfully!'],
    [
      'a failed signature',
      () =>
        jest
          .spyOn(algosdk.Transaction.prototype, 'signTxn')
          .mockImplementation(() => {
            throw new Error('no signature');
          }),
      'no signature',
    ],
  ])('zeroes both copies of the key after %s', async (_name, setup, shown) => {
    seedWallet();
    setup();
    const screen = await scan();
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(mockCheckedKeys).toHaveLength(2);
    expect(mockCheckedKeys[0]).not.toBe(mockCheckedKeys[1]);
    for (const key of mockCheckedKeys) {
      expect(key).toHaveLength(64);
      expect(key.every((byte) => byte === 0)).toBe(true);
    }
  });

  it('zeroes the scanned key when the import is refused', async () => {
    seedWallet(record('old', LEDGER));
    await expectRefused(await scan(), CANT_TAKE_KEY);
    expect(mockCheckedKeys).toHaveLength(1);
    expect(mockCheckedKeys[0].every((byte) => byte === 0)).toBe(true);
  });
});
