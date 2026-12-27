import { activateApproval } from './helpers/activateApproval';
import React from 'react';
import { Text as MockText } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { getNetworkConfig } from '@/services/network/config';
import { useGroupsStore, type GroupRow } from '@/store/groupsStore';
import { formatAddress } from '@/utils/address';
import TransactionConfirmationScreen from '../TransactionConfirmationScreen';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const recipient = makeAddress(2);
const mockReplace = jest.fn();
const mockDispatch = jest.fn();
const mockParams = {
  networkId: VOI,
  recipient,
  recipientName: 'Saved name',
  amount: '1',
  assetSymbol: 'VOI',
  estimatedFee: 1000,
  fromAccount: { address: makeAddress(1) },
};

let mockMessagingEnabled = true;
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => mockMessagingEnabled,
}));
let mockSession: number | null = 1;
jest.mock('@/screens/social/useMessagingSession', () => ({
  useMessagingSession: () => mockSession,
}));
jest.mock('@/store/groupsStore', () => {
  const useGroupsStore = require('zustand').create(() => ({
    groups: {},
    refresh: jest.fn(async () => {}),
  }));
  return {
    useGroupsStore,
    // The store's own hook: the active account's row at this address.
    useGroupThread: (group: string) =>
      useGroupsStore(
        (state: { groups: Record<string, unknown> }) =>
          state.groups[group] ?? null
      ),
  };
});
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({ replace: mockReplace, dispatch: mockDispatch }),
  CommonActions: { reset: (state: unknown) => ({ type: 'RESET', state }) },
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (select: (state: unknown) => unknown) =>
    select({ wallet: { accounts: [] } }),
}));
jest.mock('@/services/names', () => ({ getNameProvider: () => null }));
jest.mock('@/services/network', () => ({}));
jest.mock('@/services/transactions/arc200', () => ({}));
jest.mock('@/services/transactions/arc72', () => ({}));
jest.mock('@/hooks/useArc200Confirmation', () => ({
  useArc200Confirmation: () => ({}),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({ cleanup: jest.fn() }),
}));
jest.mock(
  '@/components/UnifiedTransactionAuthModal',
  () =>
    function MockAuth({
      visible,
      message,
      onComplete,
    }: {
      visible: boolean;
      message: string;
      onComplete: (success: boolean, result: { transactionId: string }) => void;
    }) {
      return visible ? (
        <MockText onPress={() => onComplete(true, { transactionId: 'tx' })}>
          {message}
        </MockText>
      ) : null;
    }
);
const mockVerification = jest.fn(
  ({ recipientLabel }: { recipientLabel: string }) => (
    <MockText>Verified recipient: {recipientLabel}</MockText>
  )
);
jest.mock(
  '@/components/ledger/TransactionVerification',
  () => (props: { recipientLabel: string }) => mockVerification(props)
);
jest.mock('@/components/common/GlassSurface', () => {
  const { View } = require('react-native');
  return {
    GlassSurface: ({ children }: { children: React.ReactNode }) => (
      <View testID="glass-surface">{children}</View>
    ),
  };
});
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/ErrorStateView', () => ({
  ErrorStateView: () => null,
}));
jest.mock('@/components/network/NetworkBadge', () => () => null);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const refresh = jest.mocked(useGroupsStore.getState().refresh);
const member = {
  group: recipient,
  name: 'Trip fund',
  membership: 'member',
  hidden: true,
} as GroupRow;

beforeEach(() => {
  mockSession = 1;
  mockMessagingEnabled = true;
  mockParams.networkId = VOI;
  useGroupsStore.setState({ groups: {} });
});

it('passes the transaction details to verification without an outer glass surface', async () => {
  const view = await render(<TransactionConfirmationScreen />);
  const network = getNetworkConfig(VOI);
  expect(mockVerification).toHaveBeenLastCalledWith({
    fromAddress: mockParams.fromAccount.address,
    signingAddress: mockParams.fromAccount.address,
    recipient,
    recipientLabel: mockParams.recipientName,
    amount: mockParams.amount,
    assetSymbol: mockParams.assetSymbol,
    assetId: undefined,
    fee: mockParams.estimatedFee,
    total: '1.001000',
    note: undefined,
    networkToken: network.nativeToken,
    isVoiTransaction: true,
    isNftTransfer: false,
    nftToken: undefined,
    isLedgerSigner: false,
    canSign: true,
    networkName: network.name,
    networkColor: network.color,
    assetImageUrl: undefined,
  });
  expect(view.getByText('Verified recipient: Saved name')).toBeTruthy();
  for (const surface of view.getAllByTestId('glass-surface')) {
    expect(within(surface).queryByText(/Verified recipient:/)).toBeNull();
  }
});

it('identifies a member group even when hidden and passes its name to verification', async () => {
  useGroupsStore.setState({ groups: { [recipient]: member } });
  const view = await render(<TransactionConfirmationScreen />);
  expect(view.getByText('Trip fund')).toBeTruthy();
  expect(view.getByText('Group')).toBeTruthy();
  expect(view.getByText(formatAddress(recipient))).toBeTruthy();
  expect(view.getByText('Verified recipient: Trip fund')).toBeTruthy();
  expect(view.queryByText(/members manage it/)).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

it('uses the group name for authorization and the transaction result', async () => {
  useGroupsStore.setState({ groups: { [recipient]: member } });
  const view = await render(<TransactionConfirmationScreen />);
  await activateApproval(view.getByText('Confirm & Send'));
  await fireEvent.press(
    view.getByText('Authenticate to send 1 VOI to Trip fund')
  );
  const reset = mockDispatch.mock.calls[0][0]({ routes: [] });
  expect(reset.state.routes[reset.state.index]).toMatchObject({
    name: 'TransactionResult',
    params: { recipient, recipientName: 'Trip fund' },
  });
});

it('warns on another network without labeling the recipient as a group', async () => {
  mockParams.networkId = ALGO;
  useGroupsStore.setState({ groups: { [recipient]: member } });
  const view = await render(<TransactionConfirmationScreen />);
  expect(view.queryByText('Group')).toBeNull();
  expect(view.getByText('Saved name')).toBeTruthy();
  expect(view.getByText('Verified recipient: Saved name')).toBeTruthy();
  expect(
    view.getByText(
      'This is the address of the group "Trip fund" on Voi Network. Its members manage it only on Voi Network, so the group may not be able to use funds sent on Algorand.'
    )
  ).toBeTruthy();
  expect(refresh).not.toHaveBeenCalled();
});

it.each(['removed', 'unknown', undefined] as const)(
  'keeps ordinary labels for membership %s',
  async (membership) => {
    useGroupsStore.setState({
      groups: { [recipient]: { ...member, membership } },
    });
    const view = await render(<TransactionConfirmationScreen />);
    expect(view.getByText('Saved name')).toBeTruthy();
    expect(view.getByText('Verified recipient: Saved name')).toBeTruthy();
    expect(view.queryByText('Group')).toBeNull();
    expect(view.queryByText(/members manage it/)).toBeNull();
  }
);

it('refreshes an unmatched address once and recognizes a newly loaded unnamed group', async () => {
  const view = await render(<TransactionConfirmationScreen />);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(view.queryByText('Group')).toBeNull();
  expect(view.queryByText(/members manage it/)).toBeNull();
  await act(() => {
    useGroupsStore.setState({
      groups: { [recipient]: { ...member, name: undefined } },
    });
  });
  expect(view.getByText('Group chat')).toBeTruthy();
  expect(view.getByText('Verified recipient: Group chat')).toBeTruthy();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('refreshes an unmatched address on another network and warns when it matches', async () => {
  mockParams.networkId = ALGO;
  const view = await render(<TransactionConfirmationScreen />);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(view.queryByText('Group')).toBeNull();
  expect(view.queryByText(/members manage it/)).toBeNull();
  await act(() => {
    useGroupsStore.setState({ groups: { [recipient]: member } });
  });
  expect(view.getByText(/members manage it/)).toBeTruthy();
  expect(view.queryByText('Group')).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it.each([VOI, ALGO])(
  'does not refresh groups on %s while messaging is turned off',
  async (network) => {
    mockMessagingEnabled = false;
    mockParams.networkId = network;
    await render(<TransactionConfirmationScreen />);
    expect(refresh).not.toHaveBeenCalled();
  }
);

it.each([VOI, ALGO])(
  'refreshes an unmatched address once per unlocked session on %s',
  async (networkId) => {
    mockParams.networkId = networkId;
    const view = await render(<TransactionConfirmationScreen />);
    expect(refresh).toHaveBeenCalledTimes(1);
    mockSession = null;
    await view.rerender(<TransactionConfirmationScreen />);
    expect(refresh).toHaveBeenCalledTimes(1);
    mockSession = 2;
    await view.rerender(<TransactionConfirmationScreen />);
    await view.rerender(<TransactionConfirmationScreen />);
    expect(refresh).toHaveBeenCalledTimes(2);
  }
);

it('waits for unlock before refreshing an unmatched address', async () => {
  mockSession = null;
  const view = await render(<TransactionConfirmationScreen />);
  expect(refresh).not.toHaveBeenCalled();
  mockSession = 1;
  await view.rerender(<TransactionConfirmationScreen />);
  expect(refresh).toHaveBeenCalledTimes(1);
});
