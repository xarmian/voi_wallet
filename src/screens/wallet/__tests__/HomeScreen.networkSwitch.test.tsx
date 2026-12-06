/**
 * Home shows one network: the active one. A network switch reloads the
 * account's balance and history on the new network, the asset list comes from
 * that network's balance (no combined view, no per-network breakdown, no
 * network filter), and the node notice names the active network.
 *
 * The wallet and network stores are real; the services and the child
 * components are stubs.
 */

import React from 'react';
import { act, render } from '@testing-library/react-native';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

let mockHealth: {
  isConnected: boolean;
  lastSync: number;
  algodHeight: number;
  indexerHealth: boolean;
};

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      checkNetworkHealth: async () => mockHealth,
      getCurrentNetworkId: () => 'voi-mainnet',
    }),
  },
}));
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: () => false,
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAccount: jest.fn(),
    getCurrentWallet: jest.fn(async () => null),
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
  notificationService: {},
  DEFAULT_NOTIFICATION_PREFERENCES: {},
}));
jest.mock('@/services/realtime', () => ({ realtimeService: {} }));
jest.mock('@/utils/storage', () => ({
  AppStorage: {
    getSelectedNetwork: jest.fn(async () => null),
    saveSelectedNetwork: jest.fn(async () => {}),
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
    multiRemove: jest.fn(async () => {}),
  },
}));
jest.mock('@/store/claimableStore', () => ({
  useClaimableStore: () => ({ fetchApprovals: jest.fn(async () => {}) }),
  useVisibleClaimableCountForAccount: () => 0,
  resetClaimableSession: jest.fn(),
}));
jest.mock('@/store/updateStore', () => ({
  useUpdateStore: () => ({
    isUpdateAvailable: false,
    isDownloading: false,
    isInstalling: false,
    downloadAndInstall: jest.fn(),
    dismissUpdate: jest.fn(),
    setUpdateAvailable: jest.fn(),
    checkForUpdate: jest.fn(),
  }),
}));
jest.mock('expo-updates', () => ({
  useUpdates: () => ({ isUpdatePending: false, downloadedUpdate: null }),
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useAppMode: () => 'wallet',
  useRemoteSignerStore: (selector: (state: unknown) => unknown) =>
    selector({ isInitialized: true, initialize: jest.fn() }),
}));
jest.mock('@/store/useHomeBackupReminder', () => ({
  useHomeBackupReminder: () => false,
}));
jest.mock('@/hooks/useNotificationsOffer', () => ({
  useNotificationsOffer: () => ({ visible: false, dismiss: jest.fn() }),
}));
jest.mock('@/hooks/useConnectivity', () => ({
  useConnectivity: () => ({ isOffline: false }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ updateActivity: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), dispatch: jest.fn() }),
  CommonActions: { navigate: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('react-native-reanimated', () => {
  const { View } = require('react-native');
  const same = (value: unknown) => value;
  return {
    __esModule: true,
    default: { View },
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: () => ({}),
    withDelay: (_delay: number, value: unknown) => value,
    withSpring: same,
    withTiming: same,
    Easing: { out: same, ease: 0 },
  };
});
jest.mock('@/utils/animations', () => ({ springConfigs: { smooth: {} } }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));

// Stand-ins that render what the assertions read.
jest.mock('@/components/common/UniversalHeader', () => {
  const { Text: RNText } = require('react-native');
  return {
    __esModule: true,
    default: ({ title, subtitle }: { title: string; subtitle?: string }) => (
      <>
        <RNText>{title}</RNText>
        {subtitle ? <RNText>{subtitle}</RNText> : null}
      </>
    ),
  };
});
jest.mock('@/components/assets/AssetItem', () => {
  const { Text: RNText } = require('react-native');
  return {
    __esModule: true,
    default: ({ asset }: { asset: { name?: string } }) => (
      <RNText>{`asset:${asset.name}`}</RNText>
    ),
  };
});
jest.mock('@/components/common/ErrorStateView', () => {
  const { Text: RNText } = require('react-native');
  return {
    ErrorStateView: ({
      fallbackMessage,
      testID,
    }: {
      fallbackMessage: string;
      testID?: string;
    }) => <RNText testID={testID}>{fallbackMessage}</RNText>,
  };
});
const passthrough = (name: string) => ({
  [name]: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
});
jest.mock('@/components/common/GlassCard', () => passthrough('GlassCard'));
jest.mock('@/components/common/NFTBackground', () =>
  passthrough('NFTBackground')
);
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: () => null,
}));
jest.mock('@/components/wallet/HomeEmptyState', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/wallet/WalletLoadFailedBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountListModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AddAccountModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountAvatar', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/assets/AssetOptInModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/assets/AssetFilterModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/claimable/ClaimableBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/update/UpdateBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/RemovedAccountNoticeHost', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/FoundAccountsNoticeHost', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/onboarding/OnboardingOptionsModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/remoteSigner/SignerModeBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/wallet/BackupWarningBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/wallet/RestoreResultNotice', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/notifications/NotificationsOfferBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/wallet/ControlledByNotice', () => ({
  __esModule: true,
  default: () => null,
}));

import { NetworkId } from '@/types/network';
import { clearWalletUICache, useWalletStore } from '@/store/walletStore';
import { useNetworkStore } from '@/store/networkStore';
import HomeScreen from '../HomeScreen';

const mockLoadAccountBalance = jest.fn(async () => {});
const mockLoadAccountTransactions = jest.fn(async () => {});
const account = {
  id: 'acc-1',
  address: 'A'.repeat(58),
  type: 'standard',
  label: 'Main',
};

const flush = () => act(async () => {});

// The first render loads Home's whole module graph, which can outlast the
// default 5 s while the full suite runs in parallel.
jest.setTimeout(30_000);

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockHealth = {
    isConnected: true,
    lastSync: 0,
    algodHeight: 1,
    indexerHealth: true,
  };
  clearWalletUICache();
  useNetworkStore.setState({ currentNetwork: VOI as NetworkId });
  useWalletStore.setState({
    wallet: {
      accounts: [account],
      activeAccountId: account.id,
    } as never,
    isInitialized: true,
    accountStates: {
      [account.id]: {
        isLoading: false,
        lastError: null,
        balanceError: null,
        transactionsError: null,
        recentTransactions: [],
        recentTransactionsScope: null,
        isBalanceLoading: false,
        isBackgroundRefreshing: false,
        balanceLastUpdated: 1,
        isTransactionsLoading: false,
        transactionsLoadScope: null,
        envoiName: null,
        isEnvoiLoading: false,
        balanceNetworkId: VOI as NetworkId,
        balance: {
          address: account.address,
          amount: 5_000_000n,
          minBalance: 100_000n,
          assets: [
            {
              assetId: 7,
              amount: 10n,
              decimals: 0,
              name: 'Token Seven',
              assetType: 'asa',
            },
          ],
        },
      },
    } as never,
    loadAccountBalance: mockLoadAccountBalance,
    loadAccountTransactions: mockLoadAccountTransactions,
    loadEnvoiName: jest.fn(async () => {}),
  });
});
afterEach(() => jest.restoreAllMocks());

it('reloads the balance and history when the network changes', async () => {
  await render(<HomeScreen />);
  await flush();
  expect(mockLoadAccountBalance).toHaveBeenCalledWith('acc-1');
  mockLoadAccountBalance.mockClear();
  mockLoadAccountTransactions.mockClear();

  await act(async () => {
    useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
  });
  await flush();

  expect(mockLoadAccountBalance).toHaveBeenCalledWith('acc-1');
  expect(mockLoadAccountTransactions).toHaveBeenCalledWith('acc-1');
});

it('lists the active network’s assets, with no combined view', async () => {
  const view = await render(<HomeScreen />);
  await flush();

  expect(view.getByText('asset:VOI')).toBeTruthy();
  expect(view.getByText('asset:Token Seven')).toBeTruthy();
  expect(view.queryByText('All Networks')).toBeNull();
  expect(view.getByText('Network: Voi Network')).toBeTruthy();
  // No per-network breakdown and no network filter.
  expect(view.queryByText('Voi')).toBeNull();
  expect(view.queryByText('Algorand')).toBeNull();
  expect(view.queryByLabelText(/^Filter assets by/)).toBeNull();
});

it('names the active network when its node cannot be reached', async () => {
  mockHealth = { ...mockHealth, isConnected: false };
  useNetworkStore.setState({ currentNetwork: ALGO as NetworkId });
  const view = await render(<HomeScreen />);
  await flush();

  const notice = view.getByTestId('home-network-notice');
  expect(notice).toHaveTextContent("Can't reach Algorand right now.");
  expect(view.queryByText(/the Voi network/)).toBeNull();
});
