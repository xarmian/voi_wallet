import { activateApproval } from './helpers/activateApproval';
import React from 'react';
import { Text as MockText } from 'react-native';
import { render, within } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { lightTheme } from '@/constants/themes';
import { useFriendsStore } from '@/store/friendsStore';

import { formatAddress } from '@/utils/address';
import TransactionConfirmationScreen from '../TransactionConfirmationScreen';

const VOI = 'voi-mainnet';

const recipient = makeAddress(2);
const mockReplace = jest.fn();
const mockParams = {
  networkId: VOI,
  recipient,

  amount: '1',
  assetSymbol: 'VOI',
  estimatedFee: 1000,
  fromAccount: { address: makeAddress(1) },
};

const mockMessagingEnabled = true;
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => mockMessagingEnabled,
}));
const mockSession: number | null = 1;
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
  useNavigation: () => ({ replace: mockReplace }),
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

it('marks a local nickname beside the full address and leaves it out of authentication', async () => {
  useFriendsStore.setState({
    isInitialized: true,
    friends: [
      {
        id: 'one',
        address: recipient,
        nickname: 'Mom',
        addedAt: 1,
        profileLastUpdated: 0,
        isFavorite: false,
      },
    ],
  });
  const view = await render(<TransactionConfirmationScreen />);
  expect(view.getByText('“Mom”')).toBeTruthy();
  const insets = {
    paddingTop: lightTheme.spacing.md,
    paddingHorizontal: lightTheme.spacing.md,
  };
  expect(view.getByLabelText(/Mom, your nickname/).parent).toHaveStyle(insets);
  expect(view.getByText('Sending to').parent).toHaveStyle(insets);
  expect(view.getByText(recipient)).toBeTruthy();
  await activateApproval(view.getByText('Confirm & Send'));
  expect(
    view.getByText('Authenticate to send 1 VOI to ' + formatAddress(recipient))
  ).toBeTruthy();
});

it('shows only the full address under Recipient address for an unnamed recipient', async () => {
  useFriendsStore.setState({ isInitialized: true, friends: [] });
  const view = await render(<TransactionConfirmationScreen />);
  const card = within(view.getByTestId('glass-surface'));
  expect(card.getByText(recipient)).toBeTruthy();
  expect(card.getByText('Recipient address')).toBeTruthy();
  expect(card.queryByText(formatAddress(recipient))).toBeNull();
});
