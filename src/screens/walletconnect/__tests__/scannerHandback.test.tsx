import React from 'react';
import { View } from 'react-native';
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  useNavigationBuilder,
  type NavigationProp,
  type ParamListBase,
  type RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';
import QRScannerScreen from '../QRScannerScreen';

let mockScannerProps: {
  onClose: () => void;
  onSuccess: (uri: string) => Promise<void>;
  handBackAddressLinks?: boolean;
};
jest.mock('@/components/walletconnect/QRScanner', () => ({
  __esModule: true,
  default: (props: typeof mockScannerProps) => {
    mockScannerProps = props;
    return null;
  },
}));

// Real nested stack routers keep the opener mounted while the root modal is up.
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
const ADDRESS = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const priorParams = { asset: '12345', networkId: 'algorand-mainnet' };
function Send({
  navigation,
  route,
}: {
  navigation: NavigationProp<ParamListBase>;
  route: RouteProp<ParamListBase>;
}) {
  return (
    <View
      testID="scan"
      onTouchEnd={() =>
        navigation.navigate('QRScanner', {
          returnTo: {
            routeKey: route.key,
            navigatorKey: navigation.getState().key,
          },
        })
      }
    />
  );
}
function HomeMain() {
  return <View />;
}
function Home() {
  return (
    <Stack.Navigator initialRouteName="HomeMain">
      <Stack.Screen name="HomeMain" component={HomeMain} />
      <Stack.Screen name="Send" component={Send} />
    </Stack.Navigator>
  );
}
function Main() {
  return (
    <Stack.Navigator>
      <Stack.Screen name="Home" component={Home} />
    </Stack.Navigator>
  );
}
async function mount() {
  const ref = createNavigationContainerRef<ParamListBase>();
  const view = await render(
    <NavigationContainer ref={ref}>
      <Stack.Navigator initialRouteName="Main">
        <Stack.Screen name="Main" component={Main} />
        <Stack.Screen
          name="QRScanner"
          component={QRScannerScreen as React.ComponentType<any>}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
  const homeState = () => ref.getRootState()!.routes[0].state!.routes[0].state!;
  const send = () => homeState().routes.find((route) => route.name === 'Send')!;
  const expectOnlyMain = () =>
    expect(ref.getRootState()!.routes.map((route) => route.name)).toEqual([
      'Main',
    ]);
  const openSendScanner = async () => {
    await act(async () =>
      ref.navigate('Main', {
        screen: 'Home',
        params: { screen: 'Send', params: priorParams },
      })
    );
    const key = send().key;
    await fireEvent(view.getByTestId('scan'), 'touchEnd');
    return key;
  };
  return { ref, homeState, send, expectOnlyMain, openSendScanner };
}
afterEach(async () => {
  await cleanup();
});

it('hands a value back to the same Send and ignores a second close', async () => {
  const tree = await mount();
  const key = await tree.openSendScanner();
  const callbacks = mockScannerProps;
  await act(async () => callbacks.onSuccess(ADDRESS));
  tree.expectOnlyMain();
  await act(async () => callbacks.onClose());
  tree.expectOnlyMain();
  expect(tree.send().key).toBe(key);
  expect(tree.send().params).toEqual({ ...priorParams, qrResult: ADDRESS });
  expect(tree.homeState().routes.map((route) => route.name)).toEqual([
    'HomeMain',
    'Send',
  ]);
});

it('closes the scanner opened from Home and opens Send once', async () => {
  const tree = await mount();
  await act(async () => tree.ref.navigate('QRScanner'));
  const callbacks = mockScannerProps;
  await act(async () => callbacks.onSuccess(ADDRESS));
  tree.expectOnlyMain();
  await act(async () => callbacks.onClose());
  tree.expectOnlyMain();
  expect(tree.homeState().routes.map((route) => route.name)).toEqual([
    'HomeMain',
    'Send',
  ]);
  expect(tree.send().params).toEqual({ qrResult: ADDRESS });
});

it('ignores a result that arrives after the user closed the scanner', async () => {
  const tree = await mount();
  const key = await tree.openSendScanner();
  const callbacks = mockScannerProps;
  await act(async () => callbacks.onClose());
  tree.expectOnlyMain();
  await act(async () => callbacks.onSuccess(ADDRESS));
  tree.expectOnlyMain();
  expect(tree.send().key).toBe(key);
  expect(tree.send().params).toEqual(priorParams);
});

it('ignores a result that arrives after the scanner was dismissed without its close button', async () => {
  const tree = await mount();
  const key = await tree.openSendScanner();
  const callbacks = mockScannerProps;
  // A swipe-down or hardware back removes the route without calling onClose.
  await act(async () => tree.ref.goBack());
  tree.expectOnlyMain();
  await act(async () => callbacks.onSuccess(ADDRESS));
  tree.expectOnlyMain();
  expect(tree.send().key).toBe(key);
  expect(tree.send().params).toEqual(priorParams);
});

it('asks the scanner to hand back address-only links only when it has an opener', async () => {
  const fromSend = await mount();
  await fromSend.openSendScanner();
  expect(mockScannerProps.handBackAddressLinks).toBe(true);
  await cleanup();

  const fromHome = await mount();
  await act(async () => fromHome.ref.navigate('QRScanner'));
  expect(mockScannerProps.handBackAddressLinks).toBe(false);
});
