/**
 * The reset after a switch the person chooses, run through real routers.
 *
 * The FAB opens a Home-tab screen with navigate('Main', { screen: 'Home',
 * params: { screen: 'Swap', ..., initial: false } }). Those nested params stay
 * on the Main and Home routes after the person goes back. The reset marks the
 * tab state stale, the tab navigator rebuilds its routes from Main's params,
 * and a Home route whose params still name a screen opens that screen again:
 * Swap on a network without swap. After the reset every tab must sit at its
 * root, with nothing left to re-apply.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { act, cleanup, render } from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  TabActions,
  TabRouter,
  useNavigationBuilder,
  type ParamListBase,
} from '@react-navigation/native';
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';
import { tabRootsAfterSwitch, type NavState } from '../networkSwitchNavigation';

// Minimal navigators on the real routers: every route renders, so each tab's
// nested stack is mounted, as it is once the person has visited it.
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
function TabNavigator(props: NativeStackNavigatorProps) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(
    TabRouter,
    props as never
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
const Tab = createNavigatorFactory(TabNavigator)();

const screen = (name: string) =>
  function Screen() {
    return <Text>{name}</Text>;
  };
const HomeMain = screen('HomeMain');
const Swap = screen('Swap');
const Send = screen('Send');
const AssetDetail = screen('AssetDetail');
const SettingsMain = screen('SettingsMain');
const NetworkSettings = screen('NetworkSettings');
const Discover = screen('Discover');

function Home() {
  return (
    <Stack.Navigator initialRouteName="HomeMain">
      <Stack.Screen name="HomeMain" component={HomeMain} />
      <Stack.Screen name="AssetDetail" component={AssetDetail} />
      <Stack.Screen name="Send" component={Send} />
      <Stack.Screen name="Swap" component={Swap} />
    </Stack.Navigator>
  );
}
function Settings() {
  return (
    <Stack.Navigator initialRouteName="SettingsMain">
      <Stack.Screen name="SettingsMain" component={SettingsMain} />
      <Stack.Screen name="NetworkSettings" component={NetworkSettings} />
    </Stack.Navigator>
  );
}
/** The tabs a network shows; the test network has no Friends or NFTs. */
const TESTNET_TABS = ['Home', 'Discover', 'Settings'];
function Main() {
  return (
    <Tab.Navigator>
      <Tab.Screen name="Home" component={Home} />
      <Tab.Screen name="Discover" component={Discover} />
      <Tab.Screen name="Settings" component={Settings} />
    </Tab.Navigator>
  );
}

async function mount() {
  const ref = createNavigationContainerRef<ParamListBase>();
  await render(
    <NavigationContainer ref={ref}>
      <Stack.Navigator initialRouteName="Main">
        <Stack.Screen name="Main" component={Main} />
      </Stack.Navigator>
    </NavigationContainer>
  );
  const tabs = () => ref.getRootState()!.routes[0].state!;
  const tab = (name: string) =>
    tabs().routes.find((route) => route.name === name)!;
  const stackOf = (name: string) =>
    (tab(name).state?.routes ?? []).map((route) => route.name);
  const focusedTab = () => tabs().routes[tabs().index!].name;
  /** What the FAB does for a Home-tab item (FABRadialMenu). */
  const fab = (stackScreen: string) =>
    act(async () =>
      ref.navigate('Main', {
        screen: 'Home',
        params: {
          screen: stackScreen,
          params: { accountId: 'a' },
          initial: false,
        },
      })
    );
  /** Switch tabs the way the tab bar does: Main's params are left alone. */
  const tabPress = (name: string) =>
    act(async () =>
      ref.dispatch({ ...TabActions.jumpTo(name), target: tabs().key })
    );
  const back = () => act(async () => ref.goBack());
  const resetAfterSwitch = async () => {
    const next = tabRootsAfterSwitch(
      ref.getRootState() as unknown as NavState,
      TESTNET_TABS
    );
    await act(async () => ref.resetRoot(next as never));
    // Let any nested navigation a navigator re-applies on render settle.
    await act(async () => {});
  };
  return { ref, stackOf, focusedTab, fab, tabPress, back, resetAfterSwitch };
}

afterEach(async () => {
  await cleanup();
});

it('a pill switch after FAB > Swap and Back leaves Home at its root', async () => {
  const nav = await mount();
  await nav.fab('Swap');
  expect(nav.stackOf('Home')).toEqual(['HomeMain', 'Swap']);
  await nav.back();
  expect(nav.stackOf('Home')).toEqual(['HomeMain']);

  await nav.resetAfterSwitch();

  expect(nav.focusedTab()).toBe('Home');
  expect(nav.stackOf('Home')).toEqual(['HomeMain']);
  expect(nav.ref.getCurrentRoute()?.name).toBe('HomeMain');
});

it('a switch from Settings > Network leaves every tab at its root', async () => {
  const nav = await mount();
  await nav.fab('Send');
  await nav.back();
  await act(async () => nav.ref.navigate('AssetDetail', { assetId: 0 }));
  expect(nav.stackOf('Home')).toEqual(['HomeMain', 'AssetDetail']);
  await nav.tabPress('Settings');
  await act(async () => nav.ref.navigate('NetworkSettings'));
  expect(nav.stackOf('Settings')).toEqual(['SettingsMain', 'NetworkSettings']);

  await nav.resetAfterSwitch();

  expect(nav.focusedTab()).toBe('Settings');
  expect(nav.stackOf('Settings')).toEqual(['SettingsMain']);
  expect(nav.stackOf('Home')).toEqual(['HomeMain']);
  // The Home tab, visited again, is still at its root.
  await nav.tabPress('Home');
  expect(nav.stackOf('Home')).toEqual(['HomeMain']);
  expect(nav.ref.getCurrentRoute()?.name).toBe('HomeMain');
});

it('a switch with the FAB screen still open takes Home back to its root', async () => {
  const nav = await mount();
  await nav.fab('Swap');
  await nav.resetAfterSwitch();
  expect(nav.stackOf('Home')).toEqual(['HomeMain']);
});
