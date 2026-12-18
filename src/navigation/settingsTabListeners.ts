import type {
  NavigationProp,
  ParamListBase,
  RouteProp,
} from '@react-navigation/native';

type ListenerArgs = {
  navigation: NavigationProp<ParamListBase>;
  route: RouteProp<ParamListBase>;
};

type TabRoute = {
  key: string;
  params?: object;
  state?: { routes: { name: string }[] };
};

const MAIN = 'SettingsMain';

/**
 * The screen names the Settings stack holds. The tab state carries the
 * stack's own state only once the stack has handled an action; before that
 * the stack sits at the initial state its route params gave it.
 */
function stackRouteNames(tabRoute: TabRoute): string[] {
  if (tabRoute.state) return tabRoute.state.routes.map((r) => r.name);
  const params = tabRoute.params as
    { screen?: unknown; initial?: unknown } | undefined;
  if (typeof params?.screen !== 'string') return [MAIN];
  return params.initial === false ? [MAIN, params.screen] : [params.screen];
}

/**
 * Listeners for the Settings tab: every press lands on SettingsMain alone.
 *
 * A navigate('Settings', { screen: 'NotificationSettings' }) leaves those
 * params on the tab route, and into a Settings tab that was never opened it
 * mounts the stack with that screen as the only route. The tab bar's own
 * navigate, for an unfocused tab, passes the route's params and would open
 * the nested screen again, so the listener prevents it and navigates itself:
 * back to the SettingsMain the stack holds (no remount), or, when the stack
 * holds none, with a `state` param that resets the stack to SettingsMain.
 */
export function settingsTabListeners(onPress: () => void) {
  return ({ navigation, route }: ListenerArgs) => ({
    tabPress: (event: { preventDefault: () => void }) => {
      onPress();
      event.preventDefault();

      const tabRoute: TabRoute =
        navigation.getState().routes.find((r) => r.key === route.key) ?? route;

      if (stackRouteNames(tabRoute).includes(MAIN)) {
        navigation.navigate(route.name, { screen: MAIN, pop: true });
      } else {
        navigation.navigate(route.name, {
          state: { routes: [{ name: MAIN }] },
        });
      }
    },
  });
}
