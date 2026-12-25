/**
 * What becomes of the scanner once a WalletConnect link was read. The screen,
 * the scanner and the stack are the real ones; only the link service, which
 * says whether it took the link, is replaced.
 */
import React from 'react';
import { View } from 'react-native';
import { act, cleanup, render } from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  useNavigationBuilder,
  type ParamListBase,
} from '@react-navigation/native';
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';

jest.mock('expo-camera', () => ({
  CameraView: (props: object) =>
    require('react').createElement(require('react-native').View, {
      ...props,
      testID: 'camera',
    }),
  Camera: {
    requestCameraPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));
jest.mock('@/utils/jsqrLoader', () => ({ jsQR: null }));
const mockFollow = jest.fn<Promise<boolean>, [string]>();
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: { getInstance: () => ({ testDeepLink: mockFollow }) },
}));

import QRScannerScreen from '../QRScannerScreen';

const V1 = `wc:topic-a@1?bridge=https%3A%2F%2Fbridge.example&key=${'ab'.repeat(32)}`;
const V2 = `wc:${'cd'.repeat(32)}@2?relay-protocol=irn&symKey=${'ab'.repeat(32)}`;

function Navigator(props: NativeStackNavigatorProps) {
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
const Stack = createNavigatorFactory(Navigator)();
const Blank = () => <View />;

/** The scanner, opened over the screen `Under`. */
async function openScanner() {
  const ref = createNavigationContainerRef<ParamListBase>();
  const view = await render(
    <NavigationContainer ref={ref}>
      <Stack.Navigator initialRouteName="Main">
        <Stack.Screen name="Main" component={Blank} />
        <Stack.Screen name="Under" component={Blank} />
        <Stack.Screen
          name="QRScanner"
          component={QRScannerScreen as React.ComponentType<any>}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
  await act(async () => ref.navigate('Under'));
  await act(async () => ref.navigate('QRScanner'));
  return {
    ref,
    scan: (data: string) =>
      act(async () => {
        await view
          .getByTestId('camera')
          .props.onBarcodeScanned({ type: 'qr', data });
      }),
    screens: () => ref.getRootState()!.routes.map(({ name }) => name),
  };
}

const OPEN = ['Main', 'Under', 'QRScanner'];
const CLOSED = ['Main', 'Under'];

beforeEach(() => mockFollow.mockReset());
afterEach(async () => {
  await cleanup();
});

it('closes for a v1 link that was taken', async () => {
  mockFollow.mockResolvedValue(true);
  const { scan, screens } = await openScanner();
  await scan(V1);
  expect(mockFollow.mock.calls).toEqual([[V1]]);
  expect(screens()).toEqual(CLOSED);
});

const wrapped = (uri: string): [string, string][] => [
  ['voi://wc', `voi://wc?uri=${encodeURIComponent(uri)}`],
  ['voi://connect', `voi://connect?wc_uri=${encodeURIComponent(uri)}`],
];

it.each(wrapped(V1))(
  'closes for a v1 link in a %s link that was taken',
  async (_name, link) => {
    mockFollow.mockResolvedValue(true);
    const { scan, screens } = await openScanner();
    await scan(link);
    expect(mockFollow.mock.calls).toEqual([[link]]);
    expect(screens()).toEqual(CLOSED);
  }
);

it.each([['bare', V2], ...wrapped(V2)])(
  'stays open for a v2 link that was taken: %s',
  async (_name, link) => {
    mockFollow.mockResolvedValue(true);
    const { scan, screens } = await openScanner();
    await scan(link);
    expect(mockFollow.mock.calls).toEqual([[link]]);
    expect(screens()).toEqual(OPEN);
  }
);

it('stays open and reads the next code when a v1 link was refused', async () => {
  mockFollow.mockResolvedValue(false);
  const { scan, screens } = await openScanner();
  await scan(V1);
  expect(screens()).toEqual(OPEN);
  await scan(V2);
  expect(mockFollow.mock.calls).toEqual([[V1], [V2]]);
  expect(screens()).toEqual(OPEN);
});

it('changes nothing when the link is taken after the person closed it', async () => {
  let taken!: (value: boolean) => void;
  mockFollow.mockReturnValue(new Promise((resolve) => (taken = resolve)));
  const { ref, scan, screens } = await openScanner();
  const scanning = scan(V1);
  await act(async () => ref.goBack());
  expect(screens()).toEqual(CLOSED);
  await act(async () => taken(true));
  await scanning;
  expect(screens()).toEqual(CLOSED);
});
