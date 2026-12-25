jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * Links into a screen of a tab's stack, run through real routers.
 *
 * On a cold start the tab navigator mounts only after the link has navigated
 * (MainTabNavigator renders nothing until the remote-signer store is ready), so
 * the tab's stack is built from the link's params: the link creates it with
 * the tab's root (HomeMain, FriendsList) beneath its screen, so Back on that
 * screen has somewhere to go. When the tab's stack already exists, the link
 * pushes onto it and keeps what is there. Tabs are lazy, as the app's are: a
 * tab never focused has no stack yet.
 *
 * AssetDetail is a route of the Home tab's stack, not of the root stack: an
 * asset link goes through Main > Home, pops an open scanner on the way, and is
 * refused while Main is not in the root stack. In signer mode the Home tab is
 * the signer stack, which has none of these screens: links into a tab are
 * refused.
 */
import React, { useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { act, cleanup, render } from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  TabRouter,
  useNavigationBuilder,
  type NavigationContainerRef,
  type NavigationState,
  type ParamListBase,
} from '@react-navigation/native';
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';

jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({ pair: jest.fn() }) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ cancelPairing: () => {} }),
  },
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { setNotificationTapHandler: jest.fn() },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      wallet: { activeAccountId: 'a1' },
      setActiveAccount: jest.fn(),
    }),
  },
}));
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({ currentNetwork: 'voi-mainnet' }),
  },
}));

import { DeepLinkService } from '../index';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import * as remoteSignerStore from '@/store/remoteSignerStore';

const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const PAYMENT = `algorand://${PAYEE}?amount=1`;
const LEGACY_SEND = `voi://send?to=${PAYEE}&amount=5`;
const LEGACY_RECEIVE = 'voi://receive?assetName=VOI&assetId=5';
const ASSET_QUERY = 'algorand://asset/123';
const SENDER = 'SENDERADDR';

// Minimal navigators on the real routers: every stack route renders.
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
// Lazy, as the app's bottom tabs are: a tab renders once it has been focused.
function TabNavigator(props: NativeStackNavigatorProps) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(
    TabRouter,
    props as never
  );
  const focused = state.routes[state.index].key;
  const [loaded, setLoaded] = useState([focused]);
  if (!loaded.includes(focused)) setLoaded([...loaded, focused]);
  return (
    <NavigationContent>
      {state.routes
        .filter((route) => loaded.includes(route.key))
        .map((route) => (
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
const AssetDetail = screen('AssetDetail');
const Send = screen('Send');
const Receive = screen('Receive');
const FriendsList = screen('FriendsList');
const MessagesInbox = screen('MessagesInbox');
const Chat = screen('Chat');
const AirgapHome = screen('AirgapHome');
const SettingsMain = screen('SettingsMain');
const Onboarding = screen('Onboarding');
const QRScanner = screen('QRScanner');
const ImportFlow = screen('ImportFlow');

function Home() {
  return (
    <Stack.Navigator>
      <Stack.Screen name="HomeMain" component={HomeMain} />
      <Stack.Screen name="AssetDetail" component={AssetDetail} />
      <Stack.Screen name="Send" component={Send} />
      <Stack.Screen name="Receive" component={Receive} />
    </Stack.Navigator>
  );
}
function Friends() {
  return (
    <Stack.Navigator initialRouteName="FriendsList">
      <Stack.Screen name="FriendsList" component={FriendsList} />
      <Stack.Screen name="MessagesInbox" component={MessagesInbox} />
      <Stack.Screen name="Chat" component={Chat} />
    </Stack.Navigator>
  );
}
// Signer mode's Home tab: the signer stack, with no wallet screens.
function Airgap() {
  return (
    <Stack.Navigator>
      <Stack.Screen name="AirgapHome" component={AirgapHome} />
    </Stack.Navigator>
  );
}
function Settings() {
  return (
    <Stack.Navigator>
      <Stack.Screen name="SettingsMain" component={SettingsMain} />
    </Stack.Navigator>
  );
}

// Main renders its tab navigator only once opened, as MainTabNavigator waits
// for the remote-signer store before rendering any tab. Signer mode shows Home
// (the signer stack) and Settings only.
let mainOpen = false;
let signerMode = false;
let openMain: (() => void) | null = null;
function Main() {
  const [open, setOpen] = useState(mainOpen);
  useEffect(() => {
    openMain = () => setOpen(true);
    return () => {
      openMain = null;
    };
  }, []);
  if (!open) return null;
  if (signerMode) {
    return (
      <Tab.Navigator>
        <Tab.Screen name="Home" component={Airgap} />
        <Tab.Screen name="Settings" component={Settings} />
      </Tab.Navigator>
    );
  }
  return (
    <Tab.Navigator>
      <Tab.Screen name="Home" component={Home} />
      <Tab.Screen name="Friends" component={Friends} />
      <Tab.Screen name="Settings" component={Settings} />
    </Tab.Navigator>
  );
}

type Root = 'Main' | 'Onboarding';

async function mount(
  root: Root,
  { warm, signer = false }: { warm: boolean; signer?: boolean }
) {
  mainOpen = warm;
  signerMode = signer;
  const ref = createNavigationContainerRef<ParamListBase>();
  await render(
    <NavigationContainer ref={ref}>
      <Stack.Navigator initialRouteName={root}>
        <Stack.Screen name="Onboarding" component={Onboarding} />
        <Stack.Screen name="Main" component={Main} />
        <Stack.Screen name="QRScanner" component={QRScanner} />
        <Stack.Screen name="ImportFlow" component={ImportFlow} />
      </Stack.Navigator>
    </NavigationContainer>
  );
  const rootState = () => ref.getRootState() as NavigationState;
  const rootNames = () => rootState().routes.map((route) => route.name);
  // The tab's stack in the topmost Main.
  const tabStack = (tab: string) => {
    const main = [...rootState().routes]
      .reverse()
      .find((route) => route.name === 'Main');
    const tabRoute = (main?.state as NavigationState | undefined)?.routes.find(
      (route) => route.name === tab
    );
    return (tabRoute?.state as NavigationState | undefined)?.routes;
  };
  const homeStack = () => tabStack('Home') ?? [];
  const homeNames = () => homeStack().map((route) => route.name);
  const tabNames = (tab: string) => tabStack(tab)?.map((route) => route.name);
  const open = () =>
    act(async () => {
      openMain?.();
    });
  return {
    ref,
    rootState,
    rootNames,
    homeStack,
    homeNames,
    tabStack,
    tabNames,
    open,
  };
}

describe('links into a tab keep the tab root beneath', () => {
  let service: DeepLinkService;
  let alert: jest.SpyInstance;

  const link = async (
    ref: NavigationContainerRef<ParamListBase>,
    url: string
  ) => {
    service.setNavigationRef(ref as NavigationContainerRef<any>);
    let handled = false;
    await act(async () => {
      handled = await service.testDeepLink(url);
    });
    return handled;
  };

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(RequestQueue, 'getInstance').mockReturnValue({
      getSnapshot: () => ({ head: null, result: null }),
      subscribe: () => () => {},
    } as unknown as RequestQueue);
    // Press the alert's only button, so the awaited alert settles.
    alert = jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_title, _message, buttons) => {
        buttons?.[0]?.onPress?.();
      });
    service = new DeepLinkService();
  });

  afterEach(async () => {
    service.cleanup();
    jest.restoreAllMocks();
    remoteSignerStore.useRemoteSignerStore.setState({
      appMode: 'wallet',
      isInitialized: false,
    });
    await cleanup();
  });

  it.each([
    {
      name: 'payment',
      url: PAYMENT,
      target: 'Send',
      params: { recipient: PAYEE, amount: '1' },
    },
    {
      name: 'voi://send',
      url: LEGACY_SEND,
      target: 'Send',
      params: { recipient: PAYEE, amount: '5' },
    },
    {
      name: 'voi://receive',
      url: LEGACY_RECEIVE,
      target: 'Receive',
      params: { assetName: 'VOI', assetId: 5 },
    },
  ])(
    'on a cold start a $name link leaves HomeMain beneath $target; Back returns to it',
    async ({ url, target, params }) => {
      const nav = await mount('Main', { warm: false });
      expect(await link(nav.ref, url)).toBe(true);
      await nav.open();

      expect(nav.homeNames()).toEqual(['HomeMain', target]);
      expect(nav.homeStack()[1].params).toMatchObject(params);
      expect(nav.ref.getCurrentRoute()?.name).toBe(target);

      await act(async () => nav.ref.goBack());
      expect(nav.homeNames()).toEqual(['HomeMain']);
      expect(nav.ref.getCurrentRoute()?.name).toBe('HomeMain');
      expect(alert).not.toHaveBeenCalled();
    }
  );

  it('with no scanner an asset link opens AssetDetail over HomeMain', async () => {
    const nav = await mount('Main', { warm: false });
    expect(await link(nav.ref, ASSET_QUERY)).toBe(true);
    await nav.open();

    expect(nav.rootNames()).toEqual(['Main']);
    expect(nav.homeNames()).toEqual(['HomeMain', 'AssetDetail']);
    expect(nav.homeStack()[1].params).toMatchObject({
      assetId: 123,
      accountId: 'a1',
      networkId: 'algorand-mainnet',
    });
    expect(nav.ref.getCurrentRoute()?.name).toBe('AssetDetail');
    expect(alert).not.toHaveBeenCalled();
  });

  it('with the scanner open an asset link closes it and opens AssetDetail in Home', async () => {
    const nav = await mount('Main', { warm: true });
    await act(async () => nav.ref.navigate('QRScanner'));
    expect(nav.rootNames()).toEqual(['Main', 'QRScanner']);
    expect(nav.homeNames()).toEqual(['HomeMain']);

    expect(await link(nav.ref, ASSET_QUERY)).toBe(true);

    expect(nav.rootNames()).toEqual(['Main']);
    expect(nav.homeNames()).toEqual(['HomeMain', 'AssetDetail']);
    expect(nav.homeStack()[1].params).toMatchObject({
      assetId: 123,
      accountId: 'a1',
      networkId: 'algorand-mainnet',
    });
    expect(nav.ref.getCurrentRoute()?.name).toBe('AssetDetail');
    expect(alert).not.toHaveBeenCalled();
  });

  it('with Main not in the root stack an asset link is refused', async () => {
    const nav = await mount('Onboarding', { warm: false });
    const before = nav.rootState();

    expect(await link(nav.ref, ASSET_QUERY)).toBe(false);

    expect(nav.rootState()).toEqual(before);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'No Wallet Yet',
      'Create or import an account first, then open the link again.',
      expect.any(Array)
    );
  });
  it('with Home already holding a screen a payment link pushes Send onto it', async () => {
    const nav = await mount('Main', { warm: true });
    await act(async () =>
      nav.ref.navigate('Main', {
        screen: 'Home',
        params: { screen: 'AssetDetail', params: { assetId: 7 } },
      })
    );
    expect(nav.homeNames()).toEqual(['HomeMain', 'AssetDetail']);

    expect(await link(nav.ref, PAYMENT)).toBe(true);

    expect(nav.rootNames()).toEqual(['Main']);
    expect(nav.homeNames()).toEqual(['HomeMain', 'AssetDetail', 'Send']);
    expect(nav.homeStack()[1].params).toEqual({ assetId: 7 });
    expect(nav.homeStack()[2].params).toMatchObject({
      recipient: PAYEE,
      amount: '1',
    });
    await act(async () => nav.ref.goBack());
    expect(nav.ref.getCurrentRoute()?.name).toBe('AssetDetail');
  });

  it('over another root screen a payment link opens a new Main with HomeMain beneath Send', async () => {
    const nav = await mount('Main', { warm: true });
    await act(async () => nav.ref.navigate('ImportFlow'));
    expect(nav.rootNames()).toEqual(['Main', 'ImportFlow']);

    expect(await link(nav.ref, PAYMENT)).toBe(true);

    expect(nav.rootNames()).toEqual(['Main', 'ImportFlow', 'Main']);
    expect(nav.homeNames()).toEqual(['HomeMain', 'Send']);
    await act(async () => nav.ref.goBack());
    expect(nav.ref.getCurrentRoute()?.name).toBe('HomeMain');
  });

  it('a message tap into a never-opened Friends tab leaves FriendsList beneath Chat; Back walks down to it', async () => {
    const nav = await mount('Main', { warm: true });
    expect(nav.tabStack('Friends')).toBeUndefined();

    service.setNavigationRef(nav.ref as NavigationContainerRef<any>);
    await act(async () => {
      await (service as any).handleNotificationNavigation({
        type: 'message',
        sender: SENDER,
      });
      // Chat follows the inbox after a short delay.
      await new Promise((resolve) => setTimeout(resolve, 150));
    });

    expect(nav.rootNames()).toEqual(['Main']);
    expect(nav.homeNames()).toEqual(['HomeMain']);
    expect(nav.tabNames('Friends')).toEqual([
      'FriendsList',
      'MessagesInbox',
      'Chat',
    ]);
    expect(nav.tabStack('Friends')?.[2].params).toEqual({
      friendAddress: SENDER,
    });
    expect(nav.ref.getCurrentRoute()?.name).toBe('Chat');

    await act(async () => nav.ref.goBack());
    expect(nav.ref.getCurrentRoute()?.name).toBe('MessagesInbox');
    await act(async () => nav.ref.goBack());
    expect(nav.ref.getCurrentRoute()?.name).toBe('FriendsList');
    expect(alert).not.toHaveBeenCalled();
  });

  describe('in signer mode, where Home is the signer stack', () => {
    const SIGNER_REFUSAL = [
      'Not Available',
      "Signer mode can't open this link. Open it on a device in wallet mode.",
      expect.any(Array),
    ];

    it.each([
      { name: 'a payment', url: PAYMENT },
      { name: 'a voi://send', url: LEGACY_SEND },
      { name: 'a voi://receive', url: LEGACY_RECEIVE },
      { name: 'an asset', url: ASSET_QUERY },
    ])('$name link is refused and nothing moves', async ({ url }) => {
      remoteSignerStore.useRemoteSignerStore.setState({
        appMode: 'signer',
        isInitialized: true,
      });
      const nav = await mount('Main', { warm: true, signer: true });
      const before = nav.rootState();

      expect(await link(nav.ref, url)).toBe(false);

      expect(nav.rootState()).toEqual(before);
      expect(nav.homeNames()).toEqual(['AirgapHome']);
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith(...SIGNER_REFUSAL);
    });

    it('on a cold start, before the signer store has loaded, a payment link is refused from the stored mode', async () => {
      const early = jest
        .spyOn(remoteSignerStore, 'getAppModeEarly')
        .mockResolvedValue('signer');
      const nav = await mount('Main', { warm: false, signer: true });
      const before = nav.rootState();

      expect(await link(nav.ref, PAYMENT)).toBe(false);

      expect(early).toHaveBeenCalled();
      expect(nav.rootState()).toEqual(before);
      await nav.open();
      expect(nav.homeNames()).toEqual(['AirgapHome']);
      expect(alert).toHaveBeenCalledWith(...SIGNER_REFUSAL);
    });
  });
});
