/**
 * Rows of side-by-side buttons under large text.
 *
 * In equal columns a label is fitted to its column, so above the default text
 * size "Explorer" was drawn smaller than at the default size. Above it the
 * rows now wrap and each button keeps its label's width. At the default text
 * size every row and button has exactly the styles it had before.
 *
 * Home's row is covered in HomeScreen.networkSwitch.test.tsx, whose harness
 * it needs.
 */

import React from 'react';
import { StyleSheet, ViewStyle } from 'react-native';
import { act, render } from '@testing-library/react-native';

import AirgapHomeScreen from '../remoteSigner/AirgapHomeScreen';
import FriendProfileScreen from '../social/FriendProfileScreen';
import MyProfileScreen from '../social/MyProfileScreen';
import AssetDetailScreen from '../wallet/AssetDetailScreen';
import ReceiveScreen from '../wallet/ReceiveScreen';

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

// The button's style is what the screens pass; GlassButton is tested alone.
jest.mock('@/components/common/GlassButton', () => {
  const { View } = require('react-native');
  return {
    GlassButton: ({ label, style }: { label: string; style: unknown }) => (
      <View testID={`button-${label}`} style={style} />
    ),
  };
});

let mockRouteParams: Record<string, unknown> | undefined;
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockRouteParams }),
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
}));

const mockAccount = { id: 'a', address: 'ADDR', type: 'standard' };
const mockAccounts = [mockAccount];
const mockBalance = {
  address: 'ADDR',
  amount: 1_000_000n,
  minBalance: 0n,
  assets: [],
};
const mockAccountState = {
  recentTransactions: [],
  isTransactionsLoading: false,
};
jest.mock('@/store/walletStore', () => ({
  assetTransactionsScope: (id: number) => `${id}_asa`,
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({
      loadAssetTransactions: async () => {},
      loadMoreAssetTransactions: async () => {},
      isInitialized: true,
    }),
  useAccountState: () => mockAccountState,
  useAccountBalance: () => ({ balance: mockBalance }),
  useAccounts: () => mockAccounts,
  useActiveAccount: () => mockAccount,
  useActiveAccountBalance: () => ({ balance: mockBalance, isLoading: false }),
  useAccountEnvoiName: () => ({ nameInfo: null, reload: jest.fn() }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));
const mockFriends = [{ envoiName: 'pal.voi', address: 'PAL' }];
jest.mock('@/store/friendsStore', () => ({
  useFriendsStore: (selector: (state: unknown) => unknown) =>
    selector({ friends: mockFriends, updateFriendNotes: async () => {} }),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
  useIsSwapEnabled: () => true,
}));
jest.mock('@/services/swap', () => ({
  SwapService: {
    isSwapAvailable: () => true,
    getProvider: () => ({ isTokenSwappable: async () => true }),
  },
}));
jest.mock('@/services/transactions/asa', () => ({}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: async () => mockBalance,
      getAssetTransactionHistory: async () => ({ transactions: [] }),
    }),
  },
}));
jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-qrcode-svg', () => () => null);
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ updateActivity: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/KeyboardAwareScrollView', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/envoi/EnvoiProfileCard', () => () => null);
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/UnifiedAuthModal', () => () => null);
jest.mock(
  '@/components/transaction/TransactionAddressDisplay',
  () => () => null
);

const ROWS: {
  name: string;
  Screen: React.ComponentType;
  params: Record<string, unknown> | undefined;
  labels: string[];
  row: ViewStyle;
  /** Set when each button sits in a wrapper: the wrapper's own styles. */
  wrapper?: { base: ViewStyle; column: ViewStyle };
}[] = [
  {
    name: 'My Profile, Quick Actions',
    Screen: MyProfileScreen,
    params: undefined,
    labels: ['Explorer', 'Copy', 'Share'],
    row: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  },
  {
    name: 'Friend Profile, Quick Actions',
    Screen: FriendProfileScreen,
    params: { envoiName: 'pal.voi' },
    labels: ['Message', 'Send', 'Explorer'],
    row: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  },
  {
    name: 'Asset details',
    Screen: AssetDetailScreen,
    params: { assetName: 'Asset', assetId: 7, accountId: 'a' },
    labels: ['Send', 'Swap', 'Receive'],
    row: { flexDirection: 'row', marginBottom: 24, gap: 8 },
  },
  {
    name: 'Receive',
    Screen: ReceiveScreen,
    params: undefined,
    labels: ['Copy Address', 'Share Address'],
    row: {
      width: '100%',
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 16,
    },
  },
  {
    name: 'Airgap home, secondary actions',
    Screen: AirgapHomeScreen,
    params: undefined,
    labels: ['Import from Wallet', 'Export Accounts'],
    row: { flexDirection: 'row', gap: 16 },
    wrapper: {
      base: {
        borderRadius: 16,
        backgroundColor: 'rgba(255, 255, 255, 0.85)',
        overflow: 'hidden',
      },
      column: { flex: 1, flexBasis: 0 },
    },
  },
];

/** The row and its items: the buttons, or their wrappers if they have them. */
const renderRow = async ({
  Screen,
  params,
  labels,
  wrapper,
}: (typeof ROWS)[number]) => {
  mockRouteParams = params;
  const view = await render(<Screen />);
  await act(async () => {});
  const buttons = labels.map((label) => view.getByTestId(`button-${label}`));
  const items = wrapper ? buttons.map((button) => button.parent!) : buttons;
  const row = items[0].parent!;
  // All of the row's items are in it, and nothing else is.
  expect(row.children).toEqual(items);
  return {
    row: StyleSheet.flatten(row.props.style),
    items: items.map((item) => StyleSheet.flatten(item.props.style)),
  };
};

describe.each(ROWS)('$name', (screen) => {
  it('is unchanged at the default text size', async () => {
    mockFontScale = 1;
    const { row, items } = await renderRow(screen);

    expect(row).toEqual(screen.row);
    for (const item of items) {
      expect(item).toEqual({
        ...screen.wrapper?.base,
        ...(screen.wrapper?.column ?? { flex: 1 }),
      });
    }
  });

  it.each([1.786, 3.571])(
    'wraps, each button as wide as its label needs, at font scale %s',
    async (fontScale) => {
      mockFontScale = fontScale;
      const { row, items } = await renderRow(screen);

      expect(row).toEqual({ ...screen.row, flexWrap: 'wrap' });
      for (const item of items) {
        expect(item).toStrictEqual({
          ...screen.wrapper?.base,
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 'auto',
        });
      }
    }
  );
});

it.each([1, 3.571])(
  "Friend Profile's Remove button fills its own row at font scale %s",
  async (fontScale) => {
    mockFontScale = fontScale;
    mockRouteParams = { envoiName: 'pal.voi' };
    const view = await render(<FriendProfileScreen />);

    expect(
      StyleSheet.flatten(view.getByTestId('button-Remove').props.style)
    ).toEqual({ flex: 1 });
  }
);
