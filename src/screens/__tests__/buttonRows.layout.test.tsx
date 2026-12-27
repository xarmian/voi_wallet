/**
 * Rows of side-by-side buttons, and the amounts and labelled rows around
 * them, under large text.
 *
 * In equal columns a label is fitted to its column, so above the default text
 * size "Explorer" was drawn smaller than at the default size. Above it the
 * rows now wrap and each button keeps its label's width. At the default text
 * size every row and button has exactly the styles it had before.
 *
 * An amount is fitted to one line, so it never splits inside its digits, and
 * a label and its value or badge wrap instead of squeezing each other.
 *
 * Home's row and value are covered in HomeScreen.networkSwitch.test.tsx, whose
 * harness they need.
 */

import React from 'react';
import { StyleSheet, ViewStyle } from 'react-native';
import { act, render } from '@testing-library/react-native';

import { ROW_ITEM } from '@/hooks/useEnlargedText';
import AirgapHomeScreen from '../remoteSigner/AirgapHomeScreen';
import FriendProfileScreen from '../social/FriendProfileScreen';
import MyProfileScreen from '../social/MyProfileScreen';
import AssetDetailScreen from '../wallet/AssetDetailScreen';
import ReceiveScreen from '../wallet/ReceiveScreen';
import { lightTheme } from '@/constants/themes';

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
  // The transaction row needs the decimals of its asset to show an amount.
  assets: [{ assetId: 7, assetType: 'asa', amount: 0n, decimals: 0 }],
};
const mockTimestamp = new Date(2024, 0, 2).getTime();
const mockAccountState = {
  transactionLists: {
    '7_asa': {
      transactions: [
        {
          id: 'tx',
          type: 'asset-transfer',
          from: 'OTHER',
          to: 'ADDR',
          amount: 5n,
          timestamp: mockTimestamp,
        },
      ],
      isLoading: false,
      error: null,
      hasMore: false,
      isLoadingMore: false,
    },
  },
};
jest.mock('@/store/remoteSignerStore', () => ({
  useAppMode: () => 'wallet',
}));
jest.mock('@/store/walletStore', () => ({
  assetTransactionsScope: (id: number) => `${id}_asa`,
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        loadAssetTransactions: async () => {},
        loadMoreAssetTransactions: async () => {},
        isInitialized: true,
      }),
    { getState: () => ({ loadAccountBalance: jest.fn() }) }
  ),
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
const mockFriends = [{ id: 'pal', envoiName: 'pal.voi', address: 'PAL' }];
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
jest.mock('@/components/common/Ionicons', () => {
  const { View } = require('react-native');
  return {
    Ionicons: ({ name }: { name: string }) => <View testID={`icon-${name}`} />,
  };
});
jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));
const mockWithRepeat = jest.fn();
jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual('react-native-reanimated');
  return {
    ...actual,
    __esModule: true,
    default: actual.default,
    withRepeat: (...args: unknown[]) => {
      mockWithRepeat(...args);
      return actual.withRepeat(...args);
    },
  };
});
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
  wrapper?: { base: ViewStyle };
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
    params: { friendId: 'pal' },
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
        borderRadius: lightTheme.borderRadius.lg,
        backgroundColor: 'rgba(255, 255, 255, 0.85)',
        overflow: 'hidden',
      },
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
        ...ROW_ITEM,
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
    mockRouteParams = { friendId: 'pal' };
    const view = await render(<FriendProfileScreen />);

    expect(
      StyleSheet.flatten(view.getByTestId('button-Remove').props.style)
    ).toEqual({ flex: 1 });
  }
);

const WRAPPED_ITEM = {
  flexGrow: 1,
  flexShrink: 0,
  flexBasis: 'auto',
  maxWidth: '100%',
};
const styleOf = (node: { props: { style?: unknown } }) =>
  StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;

const mount = async (
  Screen: React.ComponentType,
  params: Record<string, unknown> | undefined,
  fontScale: number
) => {
  mockFontScale = fontScale;
  mockRouteParams = params;
  const view = await render(<Screen />);
  await act(async () => {});
  return view;
};
const ASSET = { assetName: 'Asset', assetId: 7, accountId: 'a' };
const FRIEND = { friendId: 'pal' };

// In a fitted text only the line count is checked, so an amount gets one line.
describe.each([
  ['Receive', ReceiveScreen, undefined, /^1.* VOI$/],
  ['Asset details', AssetDetailScreen, ASSET, /^0 Asset$/],
] as const)('%s, the balance', (_name, Screen, params, balance) => {
  it.each([
    [1, undefined, undefined],
    [2, 1, true],
  ])(
    'at font scale %s has numberOfLines %s and adjustsFontSizeToFit %s',
    async (fontScale, numberOfLines, adjustsFontSizeToFit) => {
      const view = await mount(Screen, params, fontScale);
      const { props } = view.getByText(balance);

      expect(props.numberOfLines).toBe(numberOfLines);
      expect(props.adjustsFontSizeToFit).toBe(adjustsFontSizeToFit);
    }
  );
});

describe('Asset details, a transaction row', () => {
  const renderRow = async (fontScale: number) => {
    const view = await mount(AssetDetailScreen, ASSET, fontScale);
    const type = view.getByText('Asset Transfer');
    const badge = view.getByText('Received').parent!;
    const amount = view.getByText('+5 Asset');
    const date = view.getByText(new Date(mockTimestamp).toLocaleDateString());
    // The type stays with its icon, beside the badge; the amount is beside
    // the date.
    expect(type.parent!.parent).toBe(badge.parent);
    expect(amount.parent!.parent).toBe(date.parent);
    return {
      type: styleOf(type),
      typeGroup: styleOf(type.parent!),
      typeRow: styleOf(badge.parent!),
      amount,
      amountBox: styleOf(amount.parent!),
      amountRow: styleOf(date.parent!),
    };
  };

  it('is unchanged at the default text size', async () => {
    const row = await renderRow(1);

    expect(row.type).toMatchObject(ROW_ITEM);
    expect(row.typeGroup).toStrictEqual({
      ...ROW_ITEM,
      flexDirection: 'row',
      alignItems: 'center',
    });
    expect(row.typeRow).toStrictEqual({
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 2,
    });
    expect(row.amount.props.numberOfLines).toBe(1);
    expect(row.amount.props.ellipsizeMode).toBe('tail');
    expect(row.amount.props.adjustsFontSizeToFit).toBeUndefined();
    expect(row.amountBox).toStrictEqual(ROW_ITEM);
    expect(row.amountRow).toStrictEqual({
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
    });
  });

  it.each([2, 3.1])(
    'wraps the badge and the date, and fits the amount, at font scale %s',
    async (fontScale) => {
      const row = await renderRow(fontScale);

      expect(row.type).not.toHaveProperty('flex');
      expect(row.type.flexShrink).toBe(1);
      expect(row.typeGroup).toStrictEqual({
        flexDirection: 'row',
        alignItems: 'center',
        ...WRAPPED_ITEM,
      });
      expect(row.typeRow.flexWrap).toBe('wrap');
      expect(row.amount.props.numberOfLines).toBe(1);
      expect(row.amount.props.ellipsizeMode).toBeUndefined();
      expect(row.amount.props.adjustsFontSizeToFit).toBe(true);
      expect(row.amountBox).toStrictEqual(WRAPPED_ITEM);
      expect(row.amountRow.flexWrap).toBe('wrap');
    }
  );
});

describe('Friend Profile, a detail row', () => {
  const ROW = {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  };
  const renderDetail = async (fontScale: number) => {
    const view = await mount(FriendProfileScreen, FRIEND, fontScale);
    const value = view.getByText('pal.voi');
    expect(view.getByText('Envoi name').parent).toBe(value.parent);
    return { value: styleOf(value), row: styleOf(value.parent!) };
  };

  it('is one line at the default text size', async () => {
    const { value, row } = await renderDetail(1);

    expect(row).toStrictEqual(ROW);
    expect(Object.keys(value).sort()).toEqual([
      'color',
      'fontSize',
      'fontWeight',
    ]);
  });

  it('drops the value under its label, right-aligned, at large text', async () => {
    const { value, row } = await renderDetail(2);

    expect(row).toStrictEqual({
      ...ROW,
      flexWrap: 'wrap',
      columnGap: 16,
      rowGap: 4,
    });
    expect(value).toMatchObject({ ...WRAPPED_ITEM, textAlign: 'right' });
  });
});

describe('Airgap home', () => {
  const renderHome = async (fontScale: number) => {
    const view = await mount(AirgapHomeScreen, undefined, fontScale);
    const title = view.getByText(/^Signing Accounts/);
    const add = view.getByText('Add').parent!;
    expect(add.parent).toBe(title.parent);
    return {
      subtitle: view.getByText(/^Offline transaction signing device/),
      title: styleOf(title),
      add: styleOf(add),
      header: styleOf(title.parent!),
    };
  };
  const HEADER = {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  };

  it('is unchanged at the default text size', async () => {
    const { subtitle, title, add, header } = await renderHome(1);

    expect(subtitle.props.maxFontSizeMultiplier).toBeUndefined();
    expect(header).toStrictEqual(HEADER);
    expect(title).not.toHaveProperty('flexGrow');
    expect(add).not.toHaveProperty('marginLeft');
  });

  it("keeps 'disconnected' and the Add button whole at large text", async () => {
    const { subtitle, title, add, header } = await renderHome(3.1);

    // 12 characters on the 390 window's line, less 24 + 24 on each side.
    expect(subtitle.props.maxFontSizeMultiplier).toBeCloseTo(
      294 / (12 * 15 * 0.62),
      5
    );
    // The line height scales with the font, so it needs no change.
    expect(styleOf(subtitle).lineHeight).toBe(22);
    expect(header).toStrictEqual({ ...HEADER, flexWrap: 'wrap', gap: 8 });
    expect(title).toMatchObject(WRAPPED_ITEM);
    expect(add.marginLeft).toBe('auto');
  });

  // GlassButton is mocked here, so this covers the screen's own animations;
  // the button's glow has its own test.
  it('shows a still shield when motion is allowed', async () => {
    const view = await mount(AirgapHomeScreen, undefined, 1);

    expect(view.getByTestId('icon-shield-checkmark')).toBeTruthy();
    expect(mockWithRepeat).not.toHaveBeenCalled();
  });
});
