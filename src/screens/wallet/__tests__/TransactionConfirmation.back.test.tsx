import React from 'react';
import { Text } from 'react-native';
import {
  createNavigationContainerRef,
  NavigationContainer,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { lightTheme } from '@/constants/themes';
import { TransactionMaybeSubmittedError } from '@/types/network';
import TransactionConfirmationScreen from '../TransactionConfirmationScreen';
import { activateApproval } from './helpers/activateApproval';

const mockAuth = jest.fn();
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => false,
}));
jest.mock('@/screens/social/useMessagingSession', () => ({
  useMessagingSession: () => null,
}));
jest.mock('@/store/groupsStore', () => ({ useGroupThread: () => null }));
jest.mock('@/services/names', () => ({ getNameProvider: () => null }));
jest.mock('@/services/network', () => ({}));
jest.mock('@/services/transactions/arc200', () => ({}));
jest.mock('@/services/transactions/arc72', () => ({}));
jest.mock('@/hooks/useArc200Confirmation', () => ({
  useArc200Confirmation: () => ({ recover: async () => false }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({ cleanup: jest.fn() }),
}));
jest.mock(
  '@/components/UnifiedTransactionAuthModal',
  () => (props: unknown) => {
    mockAuth(props);
    return null;
  }
);
jest.mock('@/components/ledger/TransactionVerification', () => () => null);
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: null }),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/ErrorStateView', () => ({
  ErrorStateView: () => null,
}));
jest.mock('@/components/network/NetworkBadge', () => () => null);
jest.mock('@/components/common/GlassSurface', () => ({
  GlassSurface: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default
);
const mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const Stack = createNativeStackNavigator();
const Home = () => <Text>Home</Text>;
const Asset = () => <Text>Asset</Text>;
const Send = () => <Text>Send form</Text>;
const Receipt = () => <Text>Receipt</Text>;
const params = {
  networkId: 'voi-mainnet',
  recipient: makeAddress(2),
  amount: '1',
  assetSymbol: 'VOI',
  estimatedFee: 1000,
  fromAccount: { address: makeAddress(1) },
};

it.each([
  { outcome: 'sent', success: true, result: { transactionId: 'tx' } },
  {
    outcome: 'may have been sent',
    success: false,
    result: { error: new TransactionMaybeSubmittedError() },
  },
  {
    outcome: 'failed',
    success: false,
    result: { error: new Error('overspend') },
  },
])('Back from the receipt ($outcome)', async ({ outcome, success, result }) => {
  const navigation = createNavigationContainerRef();
  const view = await render(
    <NavigationContainer
      ref={navigation}
      initialState={{
        index: 3,
        routes: [
          { name: 'HomeMain' },
          { name: 'AssetDetail' },
          { name: 'Send' },
          { name: 'TransactionConfirmation', params },
        ],
      }}
    >
      <Stack.Navigator
        screenOptions={{ headerShown: false, animation: 'none' }}
      >
        <Stack.Screen name="HomeMain" component={Home} />
        <Stack.Screen name="AssetDetail" component={Asset} />
        <Stack.Screen name="Send" component={Send} />
        <Stack.Screen
          name="TransactionConfirmation"
          component={TransactionConfirmationScreen}
        />
        <Stack.Screen name="TransactionResult" component={Receipt} />
      </Stack.Navigator>
    </NavigationContainer>
  );

  const home = navigation.getRootState()!.routes[0];
  await activateApproval(view.getByText('Confirm & Send'));
  const auth = mockAuth.mock.calls.at(-1)[0];
  await act(async () => auth.onComplete(success, result));
  expect(view.getByText('Receipt')).toBeTruthy();

  await act(() => navigation.goBack());
  if (outcome === 'failed') {
    expect(view.getByText('Send form')).toBeTruthy();
    expect(navigation.getCurrentRoute()).toMatchObject({ name: 'Send' });
  } else {
    expect(navigation.getRootState()?.routes).toEqual([home]);
    expect(view.getByText('Home')).toBeTruthy();
    expect(view.queryByText('Send form')).toBeNull();
  }
});
