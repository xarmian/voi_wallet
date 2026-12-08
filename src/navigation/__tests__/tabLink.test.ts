import { readFileSync } from 'fs';
import { resolve } from 'path';
import { TAB_ROOTS, tabLinkParams } from '../tabLink';
import type { NavState } from '../networkSwitchNavigation';

const source = readFileSync(resolve(__dirname, '../AppNavigator.tsx'), 'utf8');

/** The components each tab is registered with, in either app mode. */
function tabComponents(): Record<string, string[]> {
  const tabs: Record<string, string[]> = {};
  for (const match of source.matchAll(
    /<Tab\.Screen\s+name="([^"]+)"\s+component=\{(\w+)\}/g
  )) {
    (tabs[match[1]] ??= []).push(match[2]);
  }
  return tabs;
}

/** A stack navigator's first screen: its initialRouteName, else its first screen. */
function initialRoute(navigator: string): string | undefined {
  const start = source.indexOf(`function ${navigator}()`);
  if (start < 0) return undefined;
  const next = source.indexOf('\nfunction ', start + 1);
  const body = source.slice(start, next < 0 ? undefined : next);
  const firstScreen = body.match(/<\w+\.Screen\s+name="([^"]+)"/);
  const named = body
    .slice(0, firstScreen?.index)
    .match(/initialRouteName="([^"]+)"/);
  return named?.[1] ?? firstScreen?.[1];
}

describe('tab roots', () => {
  it("match the first screen of each tab's stack in wallet mode", () => {
    const tabs = tabComponents();
    const roots = Object.fromEntries(
      Object.keys(TAB_ROOTS).map((tab) => [
        tab,
        // Signer mode's Home is the signer stack, which links into a tab
        // never reach: they are refused in signer mode.
        (tabs[tab] ?? [])
          .filter((component) => component !== 'AirgapStackNavigator')
          .map(initialRoute),
      ])
    );
    expect(roots).toEqual(
      Object.fromEntries(
        Object.entries(TAB_ROOTS).map(([tab, root]) => [tab, [root]])
      )
    );
    expect(tabs.Home).toContain('AirgapStackNavigator');
  });

  it('read a navigator without initialRouteName from its first screen', () => {
    expect(initialRoute('WalletStackNavigator')).toBe('HomeMain');
    expect(initialRoute('FriendsStackNavigator')).toBe('FriendsList');
    expect(initialRoute('NoSuchNavigator')).toBeUndefined();
  });
});

describe('tabLinkParams', () => {
  const main = (homeState?: NavState): NavState['routes'][number] => ({
    key: 'main',
    name: 'Main',
    state: {
      index: 0,
      routes: [
        { key: 'home', name: 'Home', state: homeState },
        { key: 'friends', name: 'Friends' },
      ],
    },
  });
  const home: NavState = {
    index: 0,
    routes: [{ key: 'hm', name: 'HomeMain' }],
  };
  const created = {
    screen: 'Home',
    params: {
      state: {
        routes: [{ name: 'HomeMain' }, { name: 'Send', params: { a: 1 } }],
      },
    },
  };
  const pushed = {
    screen: 'Home',
    params: { screen: 'Send', params: { a: 1 }, initial: false },
  };

  it('pushes onto the tab stack of a focused Main', () => {
    const root: NavState = { index: 0, routes: [main(home)] };
    expect(tabLinkParams(root, 'Home', 'Send', { a: 1 })).toEqual(pushed);
  });

  it('pushes onto the tab stack of the Main under a focused scanner', () => {
    const root: NavState = {
      index: 1,
      routes: [main(home), { key: 'scan', name: 'QRScanner' }],
    };
    expect(tabLinkParams(root, 'Home', 'Send', { a: 1 })).toEqual(pushed);
  });

  it('creates the stack when there is no state, no tab state, or the tab has none', () => {
    expect(tabLinkParams(undefined, 'Home', 'Send', { a: 1 })).toEqual(created);
    const coldMain: NavState = {
      index: 0,
      routes: [{ key: 'main', name: 'Main' }],
    };
    expect(tabLinkParams(coldMain, 'Home', 'Send', { a: 1 })).toEqual(created);
    const root: NavState = { index: 0, routes: [main(home)] };
    expect(tabLinkParams(root, 'Friends', 'MessagesInbox')).toEqual({
      screen: 'Friends',
      params: {
        state: { routes: [{ name: 'FriendsList' }, { name: 'MessagesInbox' }] },
      },
    });
  });

  it('creates the stack when another root screen is over Main (a new Main is pushed)', () => {
    const root: NavState = {
      index: 1,
      routes: [main(home), { key: 'flow', name: 'ImportFlow' }],
    };
    expect(tabLinkParams(root, 'Home', 'Send', { a: 1 })).toEqual(created);
  });
});
