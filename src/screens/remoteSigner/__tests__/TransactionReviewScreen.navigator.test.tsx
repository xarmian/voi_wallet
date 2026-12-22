/**
 * The signer's review on a real stack router. Navigating to the review while
 * it is already the current route keeps the route and replaces its params, so
 * the screen itself must start the review again for another request.
 */

// Same native-module stubs as the service's decodeTransaction tests.
jest.mock('@ledgerhq/react-native-hw-transport-ble', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@ledgerhq/react-native-hid', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@ledgerhq/hw-transport', () => ({
  __esModule: true,
  default: class {},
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
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: (select: (s: any) => unknown) =>
    select({ setPendingRequest: jest.fn() }),
}));
let mockAuthVisible = false;
jest.mock('@/components/remoteSigner/SignerAuthModal', () => ({
  __esModule: true,
  default: (props: { visible: boolean }) => {
    mockAuthVisible = props.visible;
    return null;
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getCachedAssetParams: async () => null,
      getAssetInfo: async () => {
        throw new Error('offline');
      },
    }),
  },
}));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

import React from 'react';
import { View } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  useNavigationBuilder,
  type ParamListBase,
} from '@react-navigation/native';
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';

import { makeAccount } from '@/__tests__/fixtures/algorand';
import { NETWORK_CONFIGURATIONS } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import TransactionReviewScreen from '../TransactionReviewScreen';

// A minimal navigator on the real router: every route stays mounted, as the
// screens under the current one do in the app.
function StackNavigator(props: NativeStackNavigatorProps) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(
    StackRouter,
    props
  );
  return (
    <NavigationContent>
      {state.routes.map((route) => (
        <View key={route.key}>{descriptors[route.key].render()}</View>
      ))}
    </NavigationContent>
  );
}
const Stack = createNavigatorFactory(StackNavigator)();
const Scanner = () => null;

const REVIEW = 'RemoteSignerTransactionReview';
const WARNING = 'Acknowledge dangerous transaction warning';
const voi = NETWORK_CONFIGURATIONS[NetworkId.VOI_MAINNET];
const sender = makeAccount('rs-manager').addr.toString();
const rekeyTo = makeAccount('rs-attacker').addr.toString();
const rekeyRequest = (id: string, amount: number) => ({
  id,
  txns: [
    {
      b: Buffer.from(
        algosdk.encodeUnsignedTransaction(
          algosdk.makePaymentTxnWithSuggestedParamsFromObject({
            sender,
            receiver: sender,
            amount,
            rekeyTo,
            suggestedParams: {
              fee: 1000,
              firstValid: 1,
              lastValid: 1001,
              genesisID: voi.genesisId,
              genesisHash: new Uint8Array(
                Buffer.from(voi.genesisHash, 'base64')
              ),
              flatFee: true,
              minFee: 1000,
            },
          })
        )
      ).toString('base64'),
      s: sender,
    },
  ],
});

it.each([
  ['a different id', 'request-b'],
  ['the same id and different transactions', 'request-a'],
])(
  'starts the review again when the current route is given a request with %s',
  async (_, id) => {
    const ref = createNavigationContainerRef<ParamListBase>();
    const view = await render(
      <NavigationContainer ref={ref}>
        <Stack.Navigator initialRouteName="SignRequestScanner">
          <Stack.Screen name="SignRequestScanner" component={Scanner} />
          <Stack.Screen name={REVIEW} component={TransactionReviewScreen} />
        </Stack.Navigator>
      </NavigationContainer>
    );
    const isTicked = () =>
      view.getByLabelText(WARNING).props.accessibilityState.checked;

    await act(async () =>
      ref.navigate(REVIEW, { request: rekeyRequest('request-a', 1_000_000) })
    );
    const routeKey = ref.getCurrentRoute()!.key;
    await fireEvent.press(view.getByLabelText(WARNING));
    expect(isTicked()).toBe(true);
    await fireEvent.press(view.getByLabelText('Sign'));
    await waitFor(() => expect(mockAuthVisible).toBe(true));

    await act(async () =>
      ref.navigate(REVIEW, { request: rekeyRequest(id, 2_000_000) })
    );

    // The router kept the route; only its params changed.
    expect(ref.getCurrentRoute()!.key).toBe(routeKey);
    expect(ref.getRootState()!.routes).toHaveLength(2);
    expect(view.getByText('2')).toBeTruthy();
    expect(isTicked()).toBe(false);
    expect(mockAuthVisible).toBe(false);
    await fireEvent.press(view.getByLabelText('Sign'));
    expect(mockAuthVisible).toBe(false);
  }
);
