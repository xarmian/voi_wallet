jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * Where a link's screen lands in the root stack. A link pushes its screen over
 * the root, so whatever is there (Main, or Onboarding) stays beneath it and
 * leaving the screen goes back to it; only an open scanner is replaced, and a
 * link into Main pops back to the Main already in the root stack. A signing
 * link needs a set-up wallet (Main in the root stack), and no link lands on or
 * over an open review: both are refused with an alert. A review blocks a link
 * when the review host is showing, when it is in the root stack, when it is on
 * the focused path inside any root route (a tab's stack, under a root modal
 * too), or when it is anywhere in the tab the link goes into (Home, for a
 * payment, send or receive link). A review in another tab that isn't focused
 * does not block.
 */

import { Alert } from 'react-native';
import {
  CommonActions,
  StackRouter,
  type NavigationContainerRef,
  type ParamListBase,
  type StackNavigationState,
} from '@react-navigation/native';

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
import { addOpenSheet } from '@/utils/openSheets';

const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const KEYREG = `algorand://${PAYEE}?type=keyreg`;
const APPL = `algorand://${PAYEE}?type=appl&app=123`;
const APP_QUERY = 'algorand://app/123';
const PAYMENT = `algorand://${PAYEE}?amount=1`;
const LEGACY_SEND = `voi://send?to=${PAYEE}&amount=5`;
const LEGACY_RECEIVE = 'voi://receive?assetName=VOI&assetId=5&x=1';

const NO_WALLET = [
  'No Wallet Yet',
  'Create or import an account first, then open the link again.',
];
const REQUEST_OPEN = [
  'Request Already Open',
  'Finish or close the open request, then open the link again.',
];

// The review routes the root stack itself holds.
const ROOT_REVIEW_ROUTES = [
  'KeyregConfirm',
  'AppCallConfirm',
  'AppInfoModal',
  'RemoteSignerTransactionReview',
  'UniversalTransactionSigning',
];

const TABS = ['Home', 'Friends', 'NFTs', 'Discover', 'Settings'];

let snapshot: { head: unknown; result: unknown } = {
  head: null,
  result: null,
};

/** A route, by name, or with the state of the navigator it holds. */
type RouteSpec = string | { name: string; state: StateSpec };
/** A navigator's state; `index` may be missing, as in a partial state. */
type StateSpec = { index?: number; routes: RouteSpec[] };

type BuiltRoute = { key: string; name: string; state?: BuiltState };
type BuiltState = { index?: number; routes: BuiltRoute[] };

const buildRoutes = (specs: RouteSpec[], prefix: string): BuiltRoute[] =>
  specs.map((spec, i) => {
    if (typeof spec === 'string') {
      return { key: `${prefix}${spec}-${i}`, name: spec };
    }
    const key = `${prefix}${spec.name}-${i}`;
    return {
      key,
      name: spec.name,
      state: {
        ...(spec.state.index === undefined ? {} : { index: spec.state.index }),
        routes: buildRoutes(spec.state.routes, `${key}/`),
      },
    };
  });

/** A stack's state with its last route focused. */
const stack = (names: string[]): StateSpec => ({
  index: names.length - 1,
  routes: names,
});

/** Main with `focused` the focused tab, and the given tabs' stacks. */
const mainWith = (
  focused: string,
  stacks: Record<string, StateSpec>
): RouteSpec => ({
  name: 'Main',
  state: {
    index: TABS.indexOf(focused),
    routes: TABS.map((tab) =>
      stacks[tab] ? { name: tab, state: stacks[tab] } : tab
    ),
  },
});

const makeNav = (specs: RouteSpec[]) => {
  const routes = buildRoutes(specs, '');
  return {
    isReady: jest.fn(() => true),
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    getRootState: () => ({
      key: 'root-stack',
      index: routes.length - 1,
      routes,
    }),
    addListener: jest.fn(() => () => {}),
  };
};

describe('links over the root stack', () => {
  let service: DeepLinkService;
  let alert: jest.SpyInstance;

  const open = (specs: RouteSpec[]) => {
    const nav = makeNav(specs);
    service.setNavigationRef(nav as unknown as NavigationContainerRef<any>);
    return nav;
  };

  /** The one action the link dispatched. */
  const dispatched = (nav: ReturnType<typeof makeNav>) => {
    expect(nav.dispatch).toHaveBeenCalledTimes(1);
    expect(nav.navigate).not.toHaveBeenCalled();
    return nav.dispatch.mock.calls[0][0];
  };

  const expectRefused = async (
    nav: ReturnType<typeof makeNav>,
    url: string,
    [title, message]: string[]
  ) => {
    expect(await service.testDeepLink(url)).toBe(false);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(title, message, expect.any(Array));
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    snapshot = { head: null, result: null };
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(RequestQueue, 'getInstance').mockReturnValue({
      getSnapshot: () => snapshot,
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

  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  it.each([
    ['keyreg', 'KeyregConfirm', KEYREG],
    ['appl', 'AppCallConfirm', APPL],
    ['app-query', 'AppInfoModal', APP_QUERY],
  ])(
    'over Main a %s link pushes %s, never replaces',
    async (_type, screen, url) => {
      const nav = open(['Main']);
      expect(await service.testDeepLink(url)).toBe(true);
      const action = dispatched(nav);
      expect(action.type).toBe('PUSH');
      expect(action.payload.name).toBe(screen);
      expect(action).not.toHaveProperty('source');
      expect(action).not.toHaveProperty('target');
      expect(alert).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['an unsupported argument type', 'method=claim(string)void&arg=x'],
    ['an empty method', 'method='],
    ['two methods', 'method=claim()void&method=claim()void'],
  ])('an appl link with %s is refused', async (_case, query) => {
    const nav = open(['Main']);
    await expectRefused(nav, `${APPL}&${query}`, [
      'Invalid Application Call Request',
      "This link asks for a contract call that Voi Wallet can't read safely, so it wasn't opened.",
    ]);
  });

  describe('with a bottom sheet open', () => {
    const closeSheet = jest.fn();
    let sheetClosed: () => void;
    beforeEach(() => {
      closeSheet.mockClear();
      sheetClosed = addOpenSheet(closeSheet);
    });
    afterEach(() => sheetClosed());

    it.each([
      ['keyreg', KEYREG],
      ['appl', APPL],
      ['app-query', APP_QUERY],
      ['payment', PAYMENT],
      ['legacy send', LEGACY_SEND],
      ['legacy receive', LEGACY_RECEIVE],
    ])('a %s link closes it and opens its screen', async (_type, url) => {
      const nav = open(['Main']);
      expect(await service.testDeepLink(url)).toBe(true);
      expect(closeSheet).toHaveBeenCalledTimes(1);
      expect(
        nav.dispatch.mock.calls.length + nav.navigate.mock.calls.length
      ).toBe(1);
    });

    it('a refused link leaves it open', async () => {
      const nav = open(['Main', 'KeyregConfirm']);
      await expectRefused(nav, PAYMENT, REQUEST_OPEN);
      expect(closeSheet).not.toHaveBeenCalled();
    });
  });

  it("the link's action keeps Main beneath the screen; back returns to Main", async () => {
    const nav = open(['Main']);
    expect(await service.testDeepLink(KEYREG)).toBe(true);
    const action = dispatched(nav);

    type StackState = StackNavigationState<ParamListBase>;
    const options = {
      routeNames: ['Main', 'KeyregConfirm'],
      routeParamList: {},
      routeGetIdList: {},
    };
    const router = StackRouter({});
    const root = router.getInitialState(options);
    const opened = router.getStateForAction(
      root,
      action,
      options
    ) as StackState;
    expect(opened.routes.map((r) => r.name)).toEqual(['Main', 'KeyregConfirm']);

    const left = router.getStateForAction(
      opened,
      CommonActions.goBack(),
      options
    ) as StackState;
    expect(left.routes.map((r) => r.name)).toEqual(['Main']);
  });

  it.each([
    ['keyreg', KEYREG],
    ['appl', APPL],
    ['payment', PAYMENT],
    ['legacy send', LEGACY_SEND],
  ])('over Onboarding a %s link is refused', async (_type, url) => {
    const nav = open(['Onboarding']);
    await expectRefused(nav, url, NO_WALLET);
  });

  it('over Onboarding an app-query link pushes AppInfoModal', async () => {
    const nav = open(['Onboarding']);
    expect(await service.testDeepLink(APP_QUERY)).toBe(true);
    const action = dispatched(nav);
    expect(action.type).toBe('PUSH');
    expect(action.payload.name).toBe('AppInfoModal');
    expect(alert).not.toHaveBeenCalled();
  });

  it('over SecuritySetup a keyreg link is refused', async () => {
    const nav = open(['SecuritySetup']);
    await expectRefused(nav, KEYREG, NO_WALLET);
  });

  describe.each(ROOT_REVIEW_ROUTES)('with %s open over Main', (review) => {
    it.each([
      ['keyreg', KEYREG],
      ['payment', PAYMENT],
    ])('a %s link is refused', async (_type, url) => {
      const nav = open(['Main', review]);
      await expectRefused(nav, url, REQUEST_OPEN);
    });
  });

  describe.each([
    [
      'UniversalTransactionSigning over Swap in Home',
      mainWith('Home', {
        Home: stack(['HomeMain', 'Swap', 'UniversalTransactionSigning']),
      }),
    ],
    [
      'TransactionConfirmation over Send in Home',
      mainWith('Home', {
        Home: stack(['HomeMain', 'Send', 'TransactionConfirmation']),
      }),
    ],
    [
      'TransactionConfirmation in NFTs',
      mainWith('NFTs', {
        NFTs: stack(['NFTMain', 'NFTDetail', 'TransactionConfirmation']),
      }),
    ],
    [
      'RekeyAccount in Settings',
      mainWith('Settings', {
        Settings: stack(['SettingsMain', 'RekeyAccount']),
      }),
    ],
    [
      'UniversalTransactionSigning in a Home stack with no index',
      mainWith('Home', {
        Home: { routes: ['HomeMain', 'Swap', 'UniversalTransactionSigning'] },
      }),
    ],
  ])('with %s, the focused tab', (_name, main) => {
    it.each([
      ['keyreg', KEYREG],
      ['payment', PAYMENT],
    ])('a %s link is refused', async (_type, url) => {
      const nav = open([main]);
      await expectRefused(nav, url, REQUEST_OPEN);
    });
  });

  describe('with TransactionConfirmation in NFTs while Home is focused', () => {
    const main = mainWith('Home', {
      Home: stack(['HomeMain']),
      NFTs: stack(['NFTMain', 'NFTDetail', 'TransactionConfirmation']),
    });

    it('a payment link pushes Send onto the Home stack', async () => {
      const nav = open([main]);
      expect(await service.testDeepLink(PAYMENT)).toBe(true);
      expect(alert).not.toHaveBeenCalled();
      expect(nav.dispatch).not.toHaveBeenCalled();
      expect(nav.navigate).toHaveBeenCalledTimes(1);
      expect(nav.navigate).toHaveBeenCalledWith('Main', {
        screen: 'Home',
        params: { screen: 'Send', params: expect.any(Object), initial: false },
      });
    });

    it('a keyreg link pushes KeyregConfirm', async () => {
      const nav = open([main]);
      expect(await service.testDeepLink(KEYREG)).toBe(true);
      expect(alert).not.toHaveBeenCalled();
      const action = dispatched(nav);
      expect(action.type).toBe('PUSH');
      expect(action.payload.name).toBe('KeyregConfirm');
    });
  });

  describe.each([
    [
      'TransactionConfirmation in Home while Settings is focused',
      mainWith('Settings', {
        Home: stack(['HomeMain', 'Send', 'TransactionConfirmation']),
        Settings: stack(['SettingsMain']),
      }),
    ],
    [
      'UniversalTransactionSigning in Home while Settings is focused',
      mainWith('Settings', {
        Home: stack(['HomeMain', 'Swap', 'UniversalTransactionSigning']),
        Settings: stack(['SettingsMain']),
      }),
    ],
    [
      'TransactionConfirmation in Home while NFTs is focused',
      mainWith('NFTs', {
        Home: stack(['HomeMain', 'Send', 'TransactionConfirmation']),
        NFTs: stack(['NFTMain']),
      }),
    ],
  ])('with %s, the target tab of a payment', (_name, main) => {
    it.each([
      ['payment', PAYMENT],
      ['legacy send', LEGACY_SEND],
    ])('a %s link is refused', async (_type, url) => {
      const nav = open([main]);
      await expectRefused(nav, url, REQUEST_OPEN);
    });

    it('a keyreg link pushes KeyregConfirm over the root', async () => {
      const nav = open([main]);
      expect(await service.testDeepLink(KEYREG)).toBe(true);
      expect(alert).not.toHaveBeenCalled();
      const action = dispatched(nav);
      expect(action.type).toBe('PUSH');
      expect(action.payload.name).toBe('KeyregConfirm');
    });
  });

  describe('with RekeyAccount in Settings under a root modal', () => {
    const main = mainWith('Settings', {
      Settings: stack(['SettingsMain', 'RekeyAccount']),
    });

    it.each([
      ['keyreg', KEYREG],
      ['payment', PAYMENT],
    ])('a %s link is refused', async (_type, url) => {
      const nav = open([main, 'LedgerAccountImport']);
      await expectRefused(nav, url, REQUEST_OPEN);
    });
  });

  it.each(['MnemonicImport', 'LedgerAccountImport', 'WalletConnectSessions'])(
    'with %s over Main, a payment link keeps that screen (no pop)',
    async (screen) => {
      const nav = open(['Main', screen]);
      expect(await service.testDeepLink(PAYMENT)).toBe(true);
      expect(alert).not.toHaveBeenCalled();
      expect(nav.dispatch).not.toHaveBeenCalled();
      expect(nav.navigate).toHaveBeenCalledTimes(1);
      // A new Main is pushed over the screen: its Home stack is created with
      // HomeMain beneath Send.
      expect(nav.navigate).toHaveBeenCalledWith('Main', {
        screen: 'Home',
        params: {
          state: {
            routes: [
              { name: 'HomeMain' },
              { name: 'Send', params: expect.any(Object) },
            ],
          },
        },
      });
    }
  );

  it('over Onboarding a legacy receive link is refused', async () => {
    const nav = open(['Onboarding']);
    await expectRefused(nav, LEGACY_RECEIVE, NO_WALLET);
  });

  it("over Main a legacy receive link opens Home's Receive with the params it takes", async () => {
    const nav = open(['Main']);
    expect(await service.testDeepLink(LEGACY_RECEIVE)).toBe(true);
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    // Main has no tab state yet: the Home stack is created with HomeMain
    // beneath Receive.
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: {
        state: {
          routes: [
            { name: 'HomeMain' },
            { name: 'Receive', params: { assetName: 'VOI', assetId: 5 } },
          ],
        },
      },
    });
    expect(alert).not.toHaveBeenCalled();
  });

  // The link's author chooses assetName, and Receive shows it in its title:
  // it arrives as safe text (bidi controls and separators become spaces,
  // invisible characters go, cut to 60), and a name left empty is dropped.
  it.each([
    [
      'a bidi override becomes a space',
      'AB%E2%80%AECD',
      { assetName: 'AB CD' },
    ],
    ['a zero-width space is removed', 'V%E2%80%8BOI', { assetName: 'VOI' }],
    [
      'a name of only invisible characters is dropped',
      '%E2%80%8B%E2%80%AE',
      {},
    ],
    ['an ordinary name is unchanged', 'VOI', { assetName: 'VOI' }],
    ['a long name is cut to 60', 'X'.repeat(70), { assetName: 'X'.repeat(60) }],
  ])("a legacy receive link's assetName: %s", async (_case, encoded, name) => {
    const nav = open(['Main']);
    expect(
      await service.testDeepLink(`voi://receive?assetName=${encoded}&assetId=5`)
    ).toBe(true);
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    expect(nav.navigate).toHaveBeenCalledWith('Main', {
      screen: 'Home',
      params: {
        state: {
          routes: [
            { name: 'HomeMain' },
            { name: 'Receive', params: { ...name, assetId: 5 } },
          ],
        },
      },
    });
    expect(alert).not.toHaveBeenCalled();
  });

  it('with the review host showing a request, a keyreg link is refused', async () => {
    snapshot = { head: { ref: { id: 1 } }, result: null };
    const nav = open(['Main']);
    await expectRefused(nav, KEYREG, REQUEST_OPEN);
  });

  it('over an open scanner a keyreg link replaces the scanner', async () => {
    const nav = open(['Main', 'QRScanner']);
    expect(await service.testDeepLink(KEYREG)).toBe(true);
    const action = dispatched(nav);
    expect(action).toMatchObject({
      type: 'REPLACE',
      payload: { name: 'KeyregConfirm' },
      source: 'QRScanner-1',
      target: 'root-stack',
    });
    expect(alert).not.toHaveBeenCalled();
  });
});
