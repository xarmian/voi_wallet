/**
 * Removing an asset that is not empty. The first check, the check after the
 * PIN, the builder and the network each refuse it, and each time the person
 * reads the same alert and the balance on screen is loaded again. The check, the builder and the error mapping are real.
 */
import React from 'react';
import { Alert } from 'react-native';
import type algosdk from 'algosdk';
import { act, fireEvent, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { NetworkId, TransactionRejectedError } from '@/types/network';
import AssetDetailScreen from '../AssetDetailScreen';

const NOT_EMPTY =
  'You still have some of this asset. Send it to another account first, then remove it.';
const ASSET_ID = 302189;

const mockAddress = makeAddress('opt-out:account');
const mockCreator = makeAddress('opt-out:creator');
const mockAccounts = [{ id: 'account', address: mockAddress }];
const mockAccountRead = jest.fn();
const mockSign = jest.fn();
const mockSubmit = jest.fn();
const mockWaitForConfirmation = jest.fn(async () => {});
const mockAsync = jest.fn(async () => {});
const mockLoadBalance = jest.fn(async (..._args: unknown[]) => {});
const mockGoBack = jest.fn();
const mockBalanceView = {
  balance: {
    address: mockAddress,
    amount: 1_000_000n,
    minBalance: 0n,
    assets: [{ assetId: 302189, assetType: 'asa', amount: 0n, decimals: 0 }],
  },
  reload: mockAsync,
};

jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({
    params: { assetName: 'Gold', assetId: 302189, accountId: 'account' },
  }),
  useNavigation: () => ({ navigate: jest.fn(), goBack: mockGoBack }),
}));
jest.mock('@/store/walletStore', () => {
  const state = {
    loadAssetTransactions: () => mockAsync(),
    loadMoreAssetTransactions: () => mockAsync(),
    loadAccountBalance: (...args: unknown[]) => mockLoadBalance(...args),
    refreshAllBalances: () => mockAsync(),
  };
  return {
    EMPTY_TRANSACTION_LIST: {
      transactions: [],
      isLoading: false,
      error: null,
      hasMore: false,
      isLoadingMore: false,
    },
    assetTransactionsScope: (id: number) => `${id}_asa`,
    useWalletStore: Object.assign(
      (selector: (s: unknown) => unknown) => selector(state),
      { getState: () => state }
    ),
    useAccountState: () => ({
      transactionLists: {},
    }),
    useAccountBalance: () => mockBalanceView,
    useAccounts: () => mockAccounts,
    useActiveAccount: () => mockAccounts[0],
  };
});
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ updateActivity: mockAsync }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsSwapEnabled: () => false,
}));
jest.mock('@/services/swap', () => ({
  SwapService: { isSwapAvailable: () => false },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAccount: async () => mockAccounts[0] },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signTransaction: (...args: unknown[]) => mockSign(...args),
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountBalance: async () => mockBalanceView.balance,
      getAssetTransactionHistory: async () => ({ transactions: [] }),
      getAlgodClient: () => ({
        accountInformation: () => ({ do: mockAccountRead }),
        getAssetByID: () => ({
          do: async () => ({ params: { creator: mockCreator } }),
        }),
      }),
      getSuggestedParams: async () => ({
        fee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: 'voimain-v1.0',
        genesisHash: new Uint8Array(32),
        flatFee: true,
        minFee: 1000,
      }),
      submitTransaction: mockSubmit,
      waitForConfirmation: mockWaitForConfirmation,
    }),
  },
}));
jest.mock('@/components/UnifiedAuthModal', () => {
  const { Pressable, Text } = require('react-native');
  return {
    __esModule: true,
    default: ({
      visible,
      onSuccess,
    }: {
      visible: boolean;
      onSuccess: (pin?: string) => void;
    }) =>
      visible ? (
        <Pressable onPress={() => onSuccess('1234')}>
          <Text>Approve</Text>
        </Pressable>
      ) : null,
  };
});
jest.mock('@/components/transaction/TransactionAddressDisplay', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/utils/fetchBuffered');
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
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: () => null,
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));

let alert: jest.SpyInstance;

/** What each account read in turn finds; the last one repeats. */
const balances = (...amounts: bigint[]) => {
  mockAccountRead.mockReset();
  amounts.forEach((amount, i) => {
    const info = {
      amount: 10_000_000n,
      minBalance: 100_000n,
      assets: [{ assetId: BigInt(ASSET_ID), amount }],
    };
    if (i < amounts.length - 1) mockAccountRead.mockResolvedValueOnce(info);
    else mockAccountRead.mockResolvedValue(info);
  });
};

const pressRemove = async () => {
  const screen = await render(<AssetDetailScreen />);
  await act(async () => {});
  await fireEvent.press(screen.getByText('Remove Asset'));
  await act(async () => {});
  return screen;
};

/** Remove, confirm, approve with the PIN. Returns the alert that follows. */
const removeAndApprove = async () => {
  const screen = await pressRemove();
  expect(alert).toHaveBeenCalledTimes(1);
  const [title, , buttons] = alert.mock.calls[0];
  expect(title).toBe('Remove Asset');
  await act(async () => buttons[1].onPress());
  await fireEvent.press(screen.getByText('Approve'));
  await act(async () => {});
  expect(alert).toHaveBeenCalledTimes(2);
  return alert.mock.calls[1];
};

beforeEach(() => {
  jest.clearAllMocks();
  setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockSign.mockResolvedValue(new Uint8Array([1]));
  mockSubmit.mockReset().mockResolvedValue({ txId: 'TXID', confirmed: true });
});
afterEach(() => alert.mockRestore());

it('a balance at the first check is refused without asking for approval', async () => {
  balances(25n);
  const screen = await pressRemove();
  expect(alert.mock.calls).toEqual([['Cannot Opt Out', NOT_EMPTY]]);
  expect(mockLoadBalance).toHaveBeenCalledWith('account', true);
  expect(screen.queryByText('Approve')).toBeNull();
  expect(mockSign).not.toHaveBeenCalled();
});

it.each([
  ['the check after the PIN', [0n, 25n]],
  ['the build', [0n, 0n, 25n]],
])('a balance found by %s signs nothing', async (_when, amounts) => {
  balances(...amounts);
  expect(await removeAndApprove()).toEqual(['Cannot Opt Out', NOT_EMPTY]);
  expect(mockLoadBalance).toHaveBeenCalledWith('account', true);
  expect(mockAccountRead).toHaveBeenCalledTimes(amounts.length);
  expect(mockSign).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it("the network's rejection reads the same", async () => {
  balances(0n);
  mockSubmit.mockRejectedValue(
    new TransactionRejectedError(
      'TXID',
      'TransactionPool.Remember: transaction TXID: asset 302189 not zero (6490500) after closing'
    )
  );
  expect(await removeAndApprove()).toEqual(['Cannot Opt Out', NOT_EMPTY]);
  expect(mockLoadBalance).toHaveBeenCalledWith('account', true);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

it('another failure keeps its own title', async () => {
  balances(0n);
  mockSubmit.mockRejectedValue(new Error('Network request failed'));
  const [title, message] = await removeAndApprove();
  expect(title).toBe('Opt-Out Failed');
  expect(message).not.toContain(NOT_EMPTY);
  expect(mockLoadBalance).not.toHaveBeenCalledWith('account', true);
});

it('an empty asset is removed by closing it to the account itself', async () => {
  balances(0n);
  expect((await removeAndApprove())[0]).toBe('Success');
  const txn = mockSign.mock.calls[0][0] as algosdk.Transaction;
  expect(txn.assetTransfer?.closeRemainderTo?.toString()).toBe(mockAddress);
});

it('a removal confirmed on submission is not waited for again', async () => {
  balances(0n);
  expect((await removeAndApprove())[0]).toBe('Success');
  expect(mockWaitForConfirmation).not.toHaveBeenCalled();
});
