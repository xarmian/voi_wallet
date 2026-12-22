/**
 * The wallet store's part of a post-quantum account: the import action adds
 * it and subscribes it as it does a software account, and a passed quiz shows
 * as verified. An account whose own key is not stored is subscribed without
 * message notifications.
 *
 * The heavy service graph is mocked as the sibling walletStore specs do.
 */

const mockMarkBackupVerified = jest.fn();
const mockImportFalconAccount = jest.fn();
const mockDetectRekeyedAccount = jest.fn();
const mockRepairRekeyedKey = jest.fn();
const mockAddAccount = jest.fn();
const mockGetCurrentWallet = jest.fn(async (): Promise<unknown> => null);
const mockSubscribeAccount = jest.fn(async () => true);

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getCurrentNetworkId: () => 'voi-mainnet',
    }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    markBackupVerified: (...args: unknown[]) => mockMarkBackupVerified(...args),
    importFalconAccountFromMnemonic: (...args: unknown[]) =>
      mockImportFalconAccount(...args),
    detectRekeyedAccount: (...args: unknown[]) =>
      mockDetectRekeyedAccount(...args),
    repairRekeyedKeyFromPhrase: (...args: unknown[]) =>
      mockRepairRekeyedKey(...args),
    createStandardAccount: () => mockAddAccount(),
    importStandardAccount: () => mockAddAccount(),
    addWatchAccount: () => mockAddAccount(),
    addRemoteSignerAccount: () => mockAddAccount(),
    getCurrentWallet: () => mockGetCurrentWallet(),
    getAccount: jest.fn(async () => null),
    updateAccountMetadata: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => null,
  EnvoiService: { forNetwork: () => null },
}));
jest.mock('@/services/mimir', () => ({ MimirApiService: {} }));

jest.mock('@/services/notifications', () => ({
  notificationService: {
    getDeviceId: jest.fn(() => 'device-1'),
    unsubscribeAccount: jest.fn(async () => true),
    subscribeAccount: (...args: unknown[]) =>
      mockSubscribeAccount(...(args as [])),
  },
  DEFAULT_NOTIFICATION_PREFERENCES: { messages: true, voiPayments: true },
}));

jest.mock('@/services/realtime', () => ({
  realtimeService: {
    addAddress: jest.fn(),
    removeAddress: jest.fn(),
  },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
  },
}));

import { useWalletStore } from '../walletStore';
import { AccountType } from '@/types/wallet';
import { realtimeService } from '@/services/realtime';

const ADDRESS = 'A'.repeat(58);

describe('walletStore and a post-quantum account', () => {
  beforeEach(() => {
    mockMarkBackupVerified.mockReset();
    mockImportFalconAccount.mockReset();
    mockSubscribeAccount.mockClear();
  });

  it('the store shows a verified post-quantum account', async () => {
    useWalletStore.setState({
      wallet: {
        accounts: [
          {
            id: 'pq-1',
            address: ADDRESS,
            type: AccountType.FALCON,
            backupVerified: false,
          },
        ],
      } as never,
    });
    mockMarkBackupVerified.mockResolvedValue({
      id: 'pq-1',
      address: ADDRESS,
      type: AccountType.FALCON,
      backupVerified: true,
      backupCreatedAt: '2026-12-01T00:00:00.000Z',
    });

    await useWalletStore.getState().markBackupVerified('pq-1', ADDRESS);

    expect(useWalletStore.getState().wallet!.accounts[0]).toEqual({
      id: 'pq-1',
      address: ADDRESS,
      type: AccountType.FALCON,
      backupVerified: true,
      backupCreatedAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('importFalconAccount adds the account and subscribes it with the defaults', async () => {
    const account = {
      id: 'pq-2',
      address: ADDRESS,
      type: AccountType.FALCON,
    };
    mockImportFalconAccount.mockResolvedValue({
      account,
      publicKey: new Uint8Array(0),
    });
    mockGetCurrentWallet.mockResolvedValue({ accounts: [account] });

    const result = await useWalletStore.getState().importFalconAccount({
      label: 'PQ',
      mnemonic: 'phrase',
      backupVerified: true,
    });

    expect(mockImportFalconAccount).toHaveBeenCalledWith({
      label: 'PQ',
      mnemonic: 'phrase',
      backupVerified: true,
    });
    expect(result).toEqual({ account, publicKey: new Uint8Array(0) });
    expect(useWalletStore.getState().wallet!.accounts).toEqual([account]);
    expect(mockSubscribeAccount.mock.calls).toEqual([
      [ADDRESS, { messages: true, voiPayments: true }],
    ]);
  });

  it('importFalconAccount keeps the account state of a record whose key it put back', async () => {
    const account = {
      id: 'pq-3',
      address: ADDRESS,
      type: AccountType.FALCON,
    };
    const existing = { marker: 'existing state' };
    useWalletStore.setState({
      accountStates: { 'pq-3': existing } as never,
    });
    mockImportFalconAccount.mockResolvedValue({
      account,
      publicKey: new Uint8Array(0),
      repaired: true,
    });
    mockGetCurrentWallet.mockResolvedValue({ accounts: [account] });

    const result = await useWalletStore.getState().importFalconAccount({
      mnemonic: 'phrase',
    });

    expect(result).toMatchObject({ repaired: true });
    expect(useWalletStore.getState().accountStates['pq-3']).toBe(existing);
    expect(useWalletStore.getState().wallet!.accounts).toEqual([account]);
    // Its subscription was already set up: an upsert with the defaults would
    // overwrite the preferences the user chose for it.
    expect(mockSubscribeAccount).not.toHaveBeenCalled();
  });
});

it('detectRekeyedAccount subscribes the account without message notifications', async () => {
  mockSubscribeAccount.mockClear();
  const account = { id: 'rk-1', address: ADDRESS, type: AccountType.REKEYED };
  mockDetectRekeyedAccount.mockResolvedValue(account);
  mockGetCurrentWallet.mockResolvedValue({ accounts: [account] });

  await useWalletStore.getState().detectRekeyedAccount({
    type: AccountType.REKEYED,
    originalAddress: ADDRESS,
    authAddress: 'B'.repeat(58),
    rekeyedFrom: ADDRESS,
  });

  expect(mockSubscribeAccount).toHaveBeenCalledTimes(1);
  expect(mockSubscribeAccount).toHaveBeenCalledWith(ADDRESS, {
    messages: false,
    voiPayments: true,
  });
});

describe("repairRekeyedKey: a rekeyed account's key put back from its phrase", () => {
  const record = { id: 'rk-2', address: ADDRESS, type: AccountType.REKEYED };
  const request = { mnemonic: 'phrase', backupVerified: true };
  const before = { accounts: [{ ...record, label: 'before' }] };
  const states = { 'rk-2': { marker: 'existing state' } };

  beforeEach(() => {
    mockRepairRekeyedKey.mockReset();
    mockGetCurrentWallet.mockClear();
    mockSubscribeAccount.mockClear();
    jest.mocked(realtimeService.addAddress).mockClear();
    useWalletStore.setState({
      wallet: before as never,
      accountStates: states as never,
      lastError: 'an earlier error',
      isLoading: false,
    });
  });
  afterEach(() => {
    const state = useWalletStore.getState();
    expect(state.isLoading).toBe(false);
    expect(state.accountStates).toBe(states);
    expect(mockSubscribeAccount).not.toHaveBeenCalled();
    expect(realtimeService.addAddress).not.toHaveBeenCalled();
  });

  it('a record: the wallet is read again; its state and subscriptions stay', async () => {
    const after = { accounts: [{ ...record, backupVerified: true }] };
    mockRepairRekeyedKey.mockImplementation(async () => {
      expect(useWalletStore.getState().isLoading).toBe(true);
      return record;
    });
    mockGetCurrentWallet.mockResolvedValue(after);

    await expect(
      useWalletStore.getState().repairRekeyedKey(request)
    ).resolves.toBe(record);

    expect(mockRepairRekeyedKey).toHaveBeenCalledWith(request);
    expect(useWalletStore.getState().wallet).toBe(after);
    expect(useWalletStore.getState().lastError).toBeNull();
  });

  it('null: the wallet is left alone', async () => {
    mockRepairRekeyedKey.mockResolvedValue(null);

    await expect(
      useWalletStore.getState().repairRekeyedKey(request)
    ).resolves.toBeNull();

    expect(mockGetCurrentWallet).not.toHaveBeenCalled();
    expect(useWalletStore.getState().wallet).toBe(before);
  });

  it('an error is kept as the last error and thrown', async () => {
    const error = new Error('slot in use');
    mockRepairRekeyedKey.mockRejectedValue(error);

    await expect(
      useWalletStore.getState().repairRekeyedKey(request)
    ).rejects.toBe(error);

    expect(useWalletStore.getState().lastError).toBe('slot in use');
    expect(useWalletStore.getState().wallet).toBe(before);
  });
});

it('has no create-before-backup store action', () => {
  expect(useWalletStore.getState()).not.toHaveProperty('createFalconAccount');
});

it.each([
  ['createAccount', true],
  ['importAccount', true],
  ['addWatchAccount', false],
  ['addRemoteSignerAccount', false],
] as const)('%s subscribes with messages %s', async (action, messages) => {
  mockSubscribeAccount.mockClear();
  const account = { id: 'new', address: ADDRESS };
  mockAddAccount.mockResolvedValue(account);
  mockGetCurrentWallet.mockResolvedValue({ accounts: [account] });

  await useWalletStore.getState()[action]({} as never);

  expect(mockSubscribeAccount.mock.calls).toEqual([
    [ADDRESS, { messages, voiPayments: true }],
  ]);
});
