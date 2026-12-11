/**
 * The wallet store's part of a post-quantum account: the import action adds
 * it and subscribes it without message notifications (it has no messaging
 * key), and a passed quiz shows as verified. A detected rekeyed account, whose
 * own key is not stored either, is subscribed the same way.
 *
 * The heavy service graph is mocked as the sibling walletStore specs do.
 */

const mockMarkBackupVerified = jest.fn();
const mockImportFalconAccount = jest.fn();
const mockDetectRekeyedAccount = jest.fn();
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

  it('importFalconAccount adds the account and subscribes it without message notifications', async () => {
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
    expect(mockSubscribeAccount).toHaveBeenCalledWith(
      ADDRESS,
      expect.objectContaining({ messages: false, voiPayments: true })
    );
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

it('has no create-before-backup store action', () => {
  expect(useWalletStore.getState()).not.toHaveProperty('createFalconAccount');
});
