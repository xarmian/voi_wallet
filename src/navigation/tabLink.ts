import type { NavRoute, NavState } from './networkSwitchNavigation';

/**
 * The first screen of each tab stack that links open screens in (wallet
 * mode). Pinned to the navigators in AppNavigator by tabLink.test.ts.
 */
export const TAB_ROOTS = {
  Home: 'HomeMain',
  Friends: 'FriendsList',
} as const;

/** A tab that links open screens in. */
export type LinkTab = keyof typeof TAB_ROOTS;

/** The params for navigate('Main', ...) that open a screen in a tab's stack. */
export interface TabLinkParams {
  screen: LinkTab;
  params:
    | { screen: string; params?: object; initial: false }
    | {
        state: {
          routes: [{ name: string }, { name: string; params?: object }];
        };
      };
}

/**
 * The Main route that navigate('Main', ...) from the root lands on: the
 * focused one, or the one under a focused scanner, which the deep-link service
 * pops on the way. Over any other root screen a new Main is pushed, which has
 * no tab state yet: none.
 */
function landingMain(root: NavState | undefined): NavRoute | undefined {
  if (!root || root.routes.length === 0) return undefined;
  const focused = root.routes[root.index ?? root.routes.length - 1];
  if (focused?.name === 'Main') return focused;
  if (focused?.name !== 'QRScanner') return undefined;
  for (let i = root.routes.length - 1; i >= 0; i--) {
    if (root.routes[i].name === 'Main') return root.routes[i];
  }
  return undefined;
}

/**
 * The params that open `screen` in `tab`'s stack with the tab's root beneath
 * it, so Back on the screen has somewhere to go.
 *
 * When the tab's stack already exists, the screen is pushed onto it
 * (`initial: false`), keeping what is there. Otherwise the stack is created
 * with the tab's root and the screen: on a cold start the tab navigator
 * mounts only after the link has navigated, and a stack built from nested
 * params alone would hold just the link's screen.
 */
export function tabLinkParams(
  rootState: NavState | undefined,
  tab: LinkTab,
  screen: string,
  params?: object
): TabLinkParams {
  const tabRoute = landingMain(rootState)?.state?.routes.find(
    (route) => route.name === tab
  );
  if (tabRoute?.state) {
    return { screen: tab, params: { screen, params, initial: false } };
  }
  return {
    screen: tab,
    params: {
      state: {
        routes: [
          { name: TAB_ROOTS[tab] },
          params === undefined ? { name: screen } : { name: screen, params },
        ],
      },
    },
  };
}
