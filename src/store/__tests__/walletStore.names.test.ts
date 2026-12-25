import { act, renderHook } from '@testing-library/react-native';
import type { NameInfo } from '@/services/names';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { NetworkId } from '@/types/network';
import type { AccountMetadata, Wallet } from '@/types/wallet';
import { useAccountEnvoiName, useWalletStore } from '../walletStore';

let mockNetworkId: NetworkId;
const mockNfd = { lookUpName: jest.fn(), getNames: jest.fn() };
const mockEnvoi = { lookUpName: jest.fn(), getNames: jest.fn() };
jest.mock('@/services/names/nfd', () => ({
  NfdNameService: { forNetwork: () => mockNfd },
}));
jest.mock('@/services/envoi', () => ({
  EnvoiService: { forNetwork: () => mockEnvoi },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ getCurrentNetworkId: () => mockNetworkId }),
  },
}));

let mockAccounts: AccountMetadata[];
const mockUpdateAccountMetadata = jest.fn(
  async (update: Partial<AccountMetadata>) => {
    const account = mockAccounts.find(
      (candidate) => candidate.id === update.id
    );
    Object.assign(account!, update);
  }
);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAccount: async (id: string) => {
      const found = mockAccounts.find((account) => account.id === id);
      if (!found) throw new Error('Account not found');
      return found;
    },
    updateAccountMetadata: (update: Partial<AccountMetadata>) =>
      mockUpdateAccountMetadata(update),
  },
}));
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/mimir', () => ({ MimirApiService: {} }));
jest.mock('@/services/notifications', () => ({
  notificationService: { getDeviceId: () => null },
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  removeItem: jest.fn(async () => {}),
}));

const id = 'acc-1';
const address = 'ADDR-acc-1';
const algo = {
  address,
  name: 'alice.algo',
  avatar: 'https://example.org/algo',
};
const voi = { address, name: 'alice.voi', avatar: 'https://example.org/voi' };
const savedAvatar = {
  avatarUrl: 'https://example.org/previous-voi',
  avatarUpdatedAt: '2025-01-01T00:00:00.000Z',
};
const store = () => useWalletStore.getState();
const switchToVoi = () => {
  mockNetworkId = NetworkId.VOI_MAINNET;
  return store().clearSingleNetworkCache();
};

function setupWallet(avatar?: typeof savedAvatar) {
  mockNetworkId = NetworkId.ALGORAND_MAINNET;
  setActiveNetworkResolver(() => mockNetworkId);
  mockAccounts = [
    { id, address, type: 'standard', ...avatar },
    { id: 'acc-2', address: 'ADDR-acc-2', type: 'standard' },
  ] as AccountMetadata[];
  const wallet = {
    id: 'w',
    activeAccountId: id,
    accounts: mockAccounts.map((account) => ({ ...account })),
  } as Wallet;
  useWalletStore.setState({
    wallet,
    accountStates: {
      [id]: {
        isLoading: false,
        lastError: null,
        balanceError: null,
        transactionsError: null,
        recentTransactions: [],
        recentTransactionsScope: null,
        isBalanceLoading: false,
        isBackgroundRefreshing: false,
        balanceLastUpdated: 0,
        balanceRefreshStartedAt: 0,
        isTransactionsLoading: false,
        transactionsLoadScope: null,
        envoiName: undefined,
        isEnvoiLoading: false,
      },
    },
  });
  mockNfd.lookUpName.mockResolvedValue(algo);
  mockNfd.getNames.mockResolvedValue(new Map([[address, algo]]));
}

it('clears names and loading flags synchronously for every account', async () => {
  setupWallet();
  await store().loadEnvoiName(id);
  expect(store().accountStates[id].envoiName).toEqual(algo);
  mockNfd.lookUpName.mockResolvedValueOnce(null);
  const pending = store().loadEnvoiName('acc-2');
  await Promise.resolve();
  expect(store().accountStates['acc-2'].isEnvoiLoading).toBe(true);

  const clearing = switchToVoi();
  for (const account of mockAccounts) {
    expect(store().accountStates[account.id].envoiName).toBeUndefined();
    expect(store().accountStates[account.id].isEnvoiLoading).toBe(false);
  }
  await Promise.all([clearing, pending]);
});

it('reloads a cached null in a batch after switching networks', async () => {
  setupWallet();
  mockNfd.getNames.mockResolvedValueOnce(new Map());
  await store().loadEnvoiNamesBatch([id]);
  expect(store().accountStates[id].envoiName).toBeNull();

  await switchToVoi();
  mockEnvoi.getNames.mockResolvedValueOnce(new Map([[address, voi]]));
  await store().loadEnvoiNamesBatch([id]);
  expect(mockEnvoi.getNames).toHaveBeenCalledWith([address]);
  expect(store().accountStates[id].envoiName).toEqual(voi);
});

describe.each(['single', 'batch'])('%s lookup', (mode) => {
  const load = () =>
    mode === 'single'
      ? store().loadEnvoiName(id)
      : store().loadEnvoiNamesBatch([id]);

  it.each<[string, NameInfo | null]>([
    ['an NFD avatar', algo],
    ['no NFD name', null],
  ])('preserves the Envoi avatar with %s', async (_, result) => {
    setupWallet(savedAvatar);
    const accounts = store().wallet!.accounts;
    mockNfd.lookUpName.mockResolvedValue(result);
    mockNfd.getNames.mockResolvedValue(
      result ? new Map([[address, result]]) : new Map()
    );
    await load();

    expect(store().accountStates[id].envoiName).toEqual(result);
    expect(store().accountStates[id].isEnvoiLoading).toBe(false);
    expect(store().wallet!.accounts).toBe(accounts);
    expect(accounts[0]).toMatchObject(savedAvatar);
    expect(mockAccounts[0]).toMatchObject(savedAvatar);
    expect(mockUpdateAccountMetadata).not.toHaveBeenCalled();
  });

  it.each<[string, NameInfo | null]>([
    ['replaces the avatar', voi],
    ['clears the avatar for a name without one', { address, name: voi.name }],
    ['clears the avatar for no name', null],
  ])('%s after switching networks', async (_, result) => {
    setupWallet(savedAvatar);
    await load();
    expect(mockAccounts[0].avatarUrl).toBe(savedAvatar.avatarUrl);

    await switchToVoi();
    mockEnvoi.lookUpName.mockResolvedValue(result);
    mockEnvoi.getNames.mockResolvedValue(new Map([[address, result]]));
    await load();

    if (mode === 'single') {
      expect(mockEnvoi.lookUpName).toHaveBeenCalledWith(address);
    } else {
      expect(mockEnvoi.getNames).toHaveBeenCalledWith([address]);
    }
    expect(store().accountStates[id].envoiName).toEqual(result);
    expect(store().wallet!.accounts[0].avatarUrl).toBe(result?.avatar);
    expect(mockAccounts[0].avatarUrl).toBe(result?.avatar);
  });

  it('a failed lookup is marked, keeps the saved avatar, and clears after a good one', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    setupWallet(savedAvatar);
    mockNetworkId = NetworkId.VOI_MAINNET;
    if (mode === 'single')
      mockEnvoi.lookUpName.mockRejectedValueOnce(new Error('503'));
    else mockEnvoi.getNames.mockResolvedValueOnce(new Map());
    await load();
    expect(store().accountStates[id].envoiName ?? null).toBeNull();
    expect(store().accountStates[id]).toMatchObject({
      envoiNameFailed: true,
      isEnvoiLoading: false,
    });
    expect(store().wallet!.accounts[0]).toMatchObject(savedAvatar);
    expect(mockUpdateAccountMetadata).not.toHaveBeenCalled();

    mockEnvoi.lookUpName.mockResolvedValueOnce(null);
    await store().loadEnvoiName(id);
    expect(store().accountStates[id].envoiNameFailed).toBe(false);
    jest.mocked(console.error).mockRestore();
  });

  it('tells an account that was never looked up from one without a name', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    setupWallet();
    mockNetworkId = NetworkId.VOI_MAINNET;
    const { result } = await renderHook(() => useAccountEnvoiName(id));
    expect(result.current).toMatchObject({ checked: false, failed: false });

    // The account can't be read: that is a failure, not an open question.
    const saved = mockAccounts;
    mockAccounts = [];
    await act(async () => store().loadEnvoiName(id));
    expect(result.current).toMatchObject({
      checked: false,
      failed: true,
      isLoading: false,
    });

    mockAccounts = saved;
    mockEnvoi.lookUpName.mockResolvedValueOnce(null);
    await act(async () => store().loadEnvoiName(id));
    expect(result.current).toMatchObject({
      nameInfo: null,
      checked: true,
      failed: false,
    });
    jest.mocked(console.error).mockRestore();
  });

  it('does not take an account new to the store for one without a name', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    setupWallet();
    const { result } = await renderHook(() => useAccountEnvoiName('acc-2'));
    expect(result.current).toMatchObject({ checked: false, failed: false });

    let finish!: (info: NameInfo | null) => void;
    mockNfd.lookUpName.mockReturnValueOnce(
      new Promise<NameInfo | null>((resolve) => {
        finish = resolve;
      })
    );
    let loading!: Promise<void>;
    await act(async () => {
      loading = store().loadEnvoiName('acc-2');
    });
    expect(result.current).toMatchObject({ checked: false, isLoading: true });
    await act(async () => {
      finish(null);
      await loading;
    });
    expect(result.current).toMatchObject({ checked: true, isLoading: false });

    // One that can't be read is a failure, with the rest of its state whole.
    mockAccounts = [];
    await act(async () => store().loadEnvoiName('acc-3'));
    expect(store().accountStates['acc-3']).toMatchObject({
      envoiNameFailed: true,
      recentTransactions: [],
    });
    jest.mocked(console.error).mockRestore();
  });

  it('ignores a result from the previous network', async () => {
    setupWallet();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mockNfd.lookUpName.mockReturnValue(pending.then(() => algo));
    mockNfd.getNames.mockReturnValue(
      pending.then(() => new Map([[address, algo]]))
    );
    const loading = load();
    await Promise.resolve();
    expect(store().accountStates[id].isEnvoiLoading).toBe(true);

    await switchToVoi();
    const cleared = store().accountStates;
    finish();
    await loading;
    expect(store().accountStates).toBe(cleared);
    expect(store().accountStates[id].envoiName).toBeUndefined();
    expect(store().wallet!.accounts[0].avatarUrl).toBeUndefined();
    expect(mockUpdateAccountMetadata).not.toHaveBeenCalled();
  });
});
