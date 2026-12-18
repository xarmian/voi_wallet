/**
 * The Settings tab press, run through real routers and the real tab bar.
 *
 * A banner on Home opens Settings > Notifications with
 * navigate('Settings', { screen: 'Notifications' }). Those params stay on the
 * Settings tab route after the person goes back to Home. Pressing the Settings
 * tab must land on SettingsMain, not reopen Notifications.
 */
import React from 'react';
import { Text, View } from 'react-native';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  TabRouter,
  useNavigationBuilder,
  type ParamListBase,
} from '@react-navigation/native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';
import { GlassTabBar } from '@/components/navigation/GlassTabBar';
import { settingsTabListeners } from '../settingsTabListeners';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/platform/nativeGlass', () => ({ useNativeGlass: () => false }));
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);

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
// Lazy like the bottom tab view: a tab mounts the first time it is focused
// and stays mounted. The real GlassTabBar handles presses.
function TabNavigator(props: NativeStackNavigatorProps) {
  const { state, descriptors, navigation, NavigationContent } =
    useNavigationBuilder(TabRouter, props as never);
  const focusedKey = state.routes[state.index].key;
  const [loaded, setLoaded] = React.useState([focusedKey]);
  if (!loaded.includes(focusedKey)) setLoaded([...loaded, focusedKey]);
  return (
    <NavigationContent>
      {state.routes
        .filter(
          (route) => loaded.includes(route.key) || route.key === focusedKey
        )
        .map((route) => (
          <View key={route.key}>{descriptors[route.key].render()}</View>
        ))}
      <GlassTabBar
        {...({
          state,
          descriptors,
          navigation,
          insets: { top: 0, bottom: 0, left: 0, right: 0 },
        } as unknown as BottomTabBarProps)}
      />
    </NavigationContent>
  );
}
const Stack = createNavigatorFactory(StackNavigator)();
const Tab = createNavigatorFactory(TabNavigator)();

const page = (name: string) =>
  function Page() {
    return <Text>{name}</Text>;
  };

const onPress = jest.fn();
// Counts SettingsMain mounts: a press must not remount an existing one.
let mainMounts = 0;
function SettingsMain() {
  React.useEffect(() => {
    mainMounts += 1;
  }, []);
  return <Text>SettingsMain</Text>;
}

function Settings() {
  return (
    <Stack.Navigator initialRouteName="SettingsMain">
      <Stack.Screen name="SettingsMain" component={SettingsMain} />
      <Stack.Screen name="Notifications" component={page('Notifications')} />
      <Stack.Screen name="About" component={page('About')} />
    </Stack.Navigator>
  );
}

async function mount() {
  const ref = createNavigationContainerRef<ParamListBase>();
  await render(
    <NavigationContainer ref={ref}>
      <Tab.Navigator>
        <Tab.Screen name="Home" component={page('HomeMain')} />
        <Tab.Screen
          name="Settings"
          component={Settings}
          listeners={settingsTabListeners(onPress)}
        />
      </Tab.Navigator>
    </NavigationContainer>
  );
  const tabs = () => ref.getRootState()!;
  const focusedTab = () => tabs().routes[tabs().index!].name;
  const settingsStack = () =>
    (
      tabs().routes.find((route) => route.name === 'Settings')!.state?.routes ??
      []
    ).map((route) => route.name);
  const pressTab = (label: string) =>
    act(async () => {
      fireEvent.press(screen.getByRole('tab', { name: label }));
    });
  return { ref, focusedTab, settingsStack, pressTab };
}

afterEach(async () => {
  onPress.mockClear();
  mainMounts = 0;
  await cleanup();
});

describe.each([
  { visited: false, leave: 'Back' },
  { visited: false, leave: 'the Home tab' },
  { visited: true, leave: 'Back' },
  { visited: true, leave: 'the Home tab' },
])(
  'banner to Notifications (Settings visited before: $visited), then $leave',
  ({ visited, leave }) => {
    it('a Settings tab press lands on SettingsMain alone', async () => {
      const nav = await mount();
      if (visited) {
        await nav.pressTab('Settings');
        await nav.pressTab('Home');
      }
      // What the 'Turn on notifications' banner on Home does.
      await act(async () =>
        nav.ref.navigate('Settings', { screen: 'Notifications' })
      );
      expect(nav.ref.getCurrentRoute()?.name).toBe('Notifications');
      if (leave === 'Back') {
        await act(async () => nav.ref.goBack());
        if (nav.focusedTab() !== 'Home') {
          await act(async () => nav.ref.goBack());
        }
      } else {
        await nav.pressTab('Home');
      }
      expect(nav.focusedTab()).toBe('Home');
      onPress.mockClear();

      await nav.pressTab('Settings');

      expect(onPress).toHaveBeenCalledTimes(1);
      expect(nav.focusedTab()).toBe('Settings');
      expect(nav.settingsStack()).toEqual(['SettingsMain']);
      expect(nav.ref.getCurrentRoute()?.name).toBe('SettingsMain');
      // The SettingsMain mounted on the first visit is kept.
      expect(mainMounts).toBe(1);
    });
  }
);

it('a Settings tab press from Home pops a deeper Settings stack', async () => {
  const nav = await mount();
  await nav.pressTab('Settings');
  await act(async () => nav.ref.navigate('Notifications'));
  await act(async () => nav.ref.navigate('About'));
  await nav.pressTab('Home');

  await nav.pressTab('Settings');

  expect(nav.settingsStack()).toEqual(['SettingsMain']);
  expect(nav.ref.getCurrentRoute()?.name).toBe('SettingsMain');
  expect(mainMounts).toBe(1);
});

it('a press on the focused Settings tab pops a nested screen', async () => {
  const nav = await mount();
  await nav.pressTab('Settings');
  await act(async () => nav.ref.navigate('Notifications'));
  expect(nav.settingsStack()).toEqual(['SettingsMain', 'Notifications']);

  await nav.pressTab('Settings');

  expect(nav.settingsStack()).toEqual(['SettingsMain']);
  expect(nav.ref.getCurrentRoute()?.name).toBe('SettingsMain');
  expect(mainMounts).toBe(1);
});

it('a press on the focused Settings tab at SettingsMain keeps it', async () => {
  const nav = await mount();
  await nav.pressTab('Settings');
  await nav.pressTab('Settings');
  expect(nav.ref.getCurrentRoute()?.name).toBe('SettingsMain');
  expect(mainMounts).toBe(1);
});

it('a first Settings tab press opens SettingsMain', async () => {
  const nav = await mount();
  await nav.pressTab('Settings');
  expect(nav.focusedTab()).toBe('Settings');
  expect(nav.ref.getCurrentRoute()?.name).toBe('SettingsMain');
});
