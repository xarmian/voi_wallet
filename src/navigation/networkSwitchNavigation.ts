import { getActiveNetworkId } from '@/services/network/activeNetwork';
import { getNetworkConfig } from '@/services/network/config';
import type { NetworkId } from '@/types/network';
import { visibleTabs } from './tabVisibility';

/** The parts of a navigation state the reset reads and writes. */
export interface NavRoute {
  key: string;
  name: string;
  params?: object;
  state?: NavState;
}
export interface NavState {
  key?: string;
  type?: string;
  stale?: boolean;
  index?: number;
  routeNames?: string[];
  routes: NavRoute[];
  history?: unknown[];
  preloadedRoutes?: unknown[];
}

/** The navigation container's ref, as far as the reset uses it. */
export interface RootNavigation {
  isReady(): boolean;
  getRootState(): NavState | undefined;
  resetRoot(state: NavState): void;
}

let rootNavigation: { current: RootNavigation | null } | null = null;

/** Register the app's navigation container ref (AppNavigator, once). */
export function setRootNavigation(ref: {
  current: RootNavigation | null;
}): void {
  rootNavigation = ref;
}

/**
 * The params a navigator route carries to open a screen inside it:
 * navigate('Main', { screen: 'Home', params: { screen: 'Swap', ... } }) leaves
 * them on the Main and Home routes after the screen is closed.
 */
const NESTED_NAVIGATION_KEYS = [
  'screen',
  'params',
  'initial',
  'state',
  'path',
  'merge',
  'pop',
];

/**
 * A navigator route without the nested navigation its params still name. The
 * reset's stale tab state is rebuilt from these params, which re-applies them:
 * a Home route left with `screen: 'Swap'` opens Swap again on the new network.
 */
function withoutNestedNavigation(route: NavRoute): NavRoute {
  if (!route.params) return route;
  const params = Object.fromEntries(
    Object.entries(route.params).filter(
      ([key]) => !NESTED_NAVIGATION_KEYS.includes(key)
    )
  );
  const { params: _dropped, ...rest } = route;
  return Object.keys(params).length > 0 ? { ...rest, params } : rest;
}

/** A stack back at its first screen. */
function atRoot(stack: NavState): NavState {
  return {
    ...stack,
    index: 0,
    routes: stack.routes.slice(0, 1),
    ...(stack.preloadedRoutes && { preloadedRoutes: [] }),
  };
}

/**
 * The navigation state after a network switch: the tabs the new network
 * shows, each stack at its root with no nested screen left in its params to
 * open again, the current tab kept if it is still shown (otherwise Home), and
 * every screen above the tabs dropped. Null when the
 * root has no tabs (onboarding, a lock or recovery stack): nothing to reset.
 */
export function tabRootsAfterSwitch(
  state: NavState,
  shownTabs: readonly string[]
): NavState | null {
  const mainIndex = state.routes.findIndex((route) => route.name === 'Main');
  if (mainIndex < 0) return null;
  const main = withoutNestedNavigation(state.routes[mainIndex]);
  const tabs = main.state;

  let nextMain: NavRoute = main;
  if (tabs) {
    const routes = tabs.routes
      .filter((route) => shownTabs.includes(route.name))
      .map(withoutNestedNavigation)
      .map((route) =>
        route.state ? { ...route, state: atRoot(route.state) } : route
      );
    const current = tabs.routes[tabs.index ?? 0]?.name;
    const focus = current && shownTabs.includes(current) ? current : 'Home';
    const index = Math.max(
      0,
      routes.findIndex((route) => route.name === focus)
    );
    // Stale: the tab router rebuilds its route names and history from the
    // navigator's tabs, keeping these routes' keys and stacks.
    nextMain = {
      ...main,
      state: { type: tabs.type, stale: true, index, routes },
    };
  }

  return {
    ...state,
    index: mainIndex,
    routes: [...state.routes.slice(0, mainIndex), nextMain],
  };
}

/**
 * After a switch the person chose: every tab back at its root on the new
 * network. Switches made inside a flow never call this, so the screen that
 * asked for the switch stays.
 */
export function resetNavigationToTabRoots(): void {
  const navigation = rootNavigation?.current;
  if (!navigation?.isReady()) return;
  const state = navigation.getRootState();
  if (!state) return;
  const shown = visibleTabs(
    getNetworkConfig(getActiveNetworkId() as NetworkId)
  );
  const next = tabRootsAfterSwitch(state, shown);
  if (next) navigation.resetRoot(next);
}
