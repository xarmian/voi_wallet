/**
 * After a confirmed rekey to a key in this wallet, an account with a chat key
 * is offered to update it, which opens the messages inbox. Every other rekey
 * ends as it always has. The router is real, and nested as in the app: the
 * rekey screen and the inbox are in the stacks of two tabs.
 */
import React from 'react';
import { Alert, View as MockView } from 'react-native';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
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
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';
import { lightTheme as mockTheme } from '@/constants/themes';
import { clearCachedKey } from '@/services/messaging/keyDerivation';
import { AccountType } from '@/types/wallet';

const mockAccount = (id: string, label: string, type: AccountType) => ({
  id,
  address: `${id.toUpperCase()}_ADDR`,
  label,
  type,
});
type MockAccount = ReturnType<typeof mockAccount>;

jest.mock('@/store/walletStore', () => {
  const { create } = require('zustand');
  return {
    useWalletStore: create(() => ({
      wallet: { activeAccountId: 'src', accounts: [] },
      loadAccountBalance: async () => {},
      refresh: async () => {},
    })),
  };
});
jest.mock('@/store/networkStore', () => {
  const { create } = require('zustand');
  const mockNetwork = create(() => 'voi-mainnet');
  return { mockNetwork, useCurrentNetwork: () => mockNetwork() };
});
let mockMessagingEnabled = true;
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => mockMessagingEnabled,
}));
let mockSignerMode = false;
jest.mock('@/store/remoteSignerStore', () => ({
  useIsSignerMode: () => mockSignerMode,
}));
const mockReadRecords = jest.fn();
jest.mock('@/services/messaging/chatKeyRecords', () => ({
  ...jest.requireActual('@/services/messaging/chatKeyRecords'),
  readChatKeyRecords: (address: string) => mockReadRecords(address),
}));
jest.mock('@/services/messaging/keyDerivation', () => ({
  clearCachedKey: jest.fn(),
}));
let mockRekeyInfo: { isRekeyed: boolean; authAddress?: string };
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ getAccountRekeyInfo: async () => mockRekeyInfo }),
  },
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  startFalconSelfTest: async () => true,
}));
jest.mock('@/hooks/useFalconReadyState', () => ({
  useFalconReadyState: () => 'ready',
}));
jest.mock('@/services/wallet/postQuantumUpgrade', () => ({
  postQuantumRepairCandidate: async () => false,
}));
jest.mock('@/services/transactions', () => ({
  TransactionService: { validateRekeyTransaction: async () => [] },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { updateAccountMetadata: async () => {} },
}));
/** The accounts whose own key this wallet can use, by id. */
let mockUsable: string[];
jest.mock('@/services/wallet/ownKeyCustody', () => {
  const held = async (accounts: { id: string }[]) =>
    accounts.filter(({ id }) => mockUsable.includes(id));
  return {
    ...jest.requireActual('@/services/wallet/ownKeyCustody'),
    filterOwnKeyAccounts: held,
    filterUsableOwnKeyAccounts: held,
  };
});
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {},
}));
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {
    rekeyToAirgap: async (account: unknown) => account,
    rekeyToLedger: async (account: unknown) => account,
  },
}));
jest.mock('@/services/auth/transactionAuthController', () => {
  const controller = { cleanup: () => {}, resetAfterDismiss: () => {} };
  return { useTransactionAuthController: () => controller };
});
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { isAuthenticated: true, isLocked: false } }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/ledger/RekeyToLedger', () => () => null);
jest.mock(
  '@/components/rekey/AirgapVerificationFlow',
  () =>
    function MockVerification({
      onVerificationSuccess,
    }: {
      onVerificationSuccess: () => void;
    }) {
      const { Text } = require('react-native');
      return <Text onPress={onVerificationSuccess}>verify</Text>;
    }
);
/** Ends the signing that is open, as the real modal does. */
let mockComplete: ((success: boolean, result?: unknown) => void) | null;
jest.mock(
  '@/components/UnifiedTransactionAuthModal',
  () =>
    function MockAuthModal({
      visible,
      onComplete,
    }: {
      visible: boolean;
      onComplete: NonNullable<typeof mockComplete>;
    }) {
      const React = require('react');
      React.useEffect(() => {
        mockComplete = visible ? onComplete : null;
      });
      return <MockView />;
    }
);

import RekeyAccountScreen from '../RekeyAccountScreen';

const { useWalletStore } = jest.requireMock('@/store/walletStore');
const { mockNetwork } = jest.requireMock('@/store/networkStore');

const SOURCE = mockAccount('src', 'Source', AccountType.STANDARD);
const TARGET = mockAccount('tgt', 'Target', AccountType.STANDARD);
const LEDGER = mockAccount('ledger', 'Nano X', AccountType.LEDGER);
const AIRGAP = mockAccount('signer', 'Phone', AccountType.REMOTE_SIGNER);
const FALCON = mockAccount('falcon', 'Falcon', AccountType.FALCON);

const record = (pk: string, auth?: string) => ({
  pk: Buffer.from(pk.padEnd(32)).toString('base64'),
  round: 1,
  intra: 0,
  txId: pk,
  ...(auth ? { m: 'ed25519', auth } : {}),
});
const NO_KEY = { v1: [], v3: [] };
/** Only the old registration. */
const V1 = { v1: [record('old')], v3: [] };
/** A current registration, made by the key of `auth`. */
const V3 = (auth: string) => ({
  v1: [record('new')],
  v3: [record('new', auth)],
});

const OUT_OF_DATE = 'Your chat key is out of date until you update it.';
const OLD_KEY = 'Chat still uses your old key until you update it.';

// Headless navigators with the real routers. Like the app's, a tab is mounted
// when it is first opened, and every screen in a stack is.
const navigatorWith = (router: typeof StackRouter, isLazy = false) =>
  function Nav(props: NativeStackNavigatorProps) {
    const { state, descriptors, NavigationContent } = useNavigationBuilder(
      router,
      props
    );
    return (
      <NavigationContent>
        {state.routes
          .filter(
            (route, i) => !isLazy || i === state.index || 'state' in route
          )
          .map(({ key }) => (
            <MockView key={key}>{descriptors[key].render()}</MockView>
          ))}
      </NavigationContent>
    );
  };
const StackNav = navigatorWith(StackRouter);
const Root = createNavigatorFactory(StackNav)();
const Settings = createNavigatorFactory(StackNav)();
const Friends = createNavigatorFactory(StackNav)();
const Tab = createNavigatorFactory(navigatorWith(TabRouter as never, true))();
const Blank = () => null;
const SettingsStack = () => (
  <Settings.Navigator>
    <Settings.Screen name="SettingsMain" component={Blank} />
    <Settings.Screen
      name="RekeyAccount"
      component={RekeyAccountScreen as never}
    />
  </Settings.Navigator>
);
const FriendsStack = () => (
  <Friends.Navigator>
    <Friends.Screen name="FriendsList" component={Blank} />
    <Friends.Screen name="MessagesInbox" component={Blank} />
    <Friends.Screen name="Chat" component={Blank} />
  </Friends.Navigator>
);
const Main = () => (
  <Tab.Navigator>
    <Tab.Screen name="Friends" component={FriendsStack} />
    <Tab.Screen name="Settings" component={SettingsStack} />
  </Tab.Navigator>
);
const container = createNavigationContainerRef<ParamListBase>();
/** The tab in front, and the screens in its stack. */
function place() {
  const tabs = container.getRootState()!.routes[0].state!;
  const tab = tabs.routes[tabs.index!];
  return [tab.name, ...(tab.state?.routes.map(({ name }) => name) ?? [])];
}
const go = (tab: string, screen: string) =>
  act(async () =>
    container.navigate('Main', {
      screen: tab,
      params: { screen, params: { accountId: 'src' }, initial: false },
    })
  );
async function open() {
  const view = await render(
    <NavigationContainer ref={container}>
      <Root.Navigator>
        <Root.Screen name="Main" component={Main} />
      </Root.Navigator>
    </NavigationContainer>
  );
  await go('Settings', 'RekeyAccount');
  expect(place()).toEqual(['Settings', 'SettingsMain', 'RekeyAccount']);
  return view;
}
type View = Awaited<ReturnType<typeof open>>;

const alerts = () => jest.mocked(Alert.alert).mock.calls;
const buttons = () =>
  alerts()
    .at(-1)![2]!
    .map(({ text }) => text);
const choose = (label: string) =>
  act(async () =>
    alerts()
      .at(-1)![2]!
      .find(({ text }) => text === label)!.onPress!()
  );
async function proceed(view: View, label: string) {
  const button = () => view.getAllByText(label).at(-1)!;
  await waitFor(() => expect(button()).toBeEnabled());
  await fireEvent.press(button());
}

/** Each flow, up to the signature. */
const flows: Record<string, (view: View) => Promise<void>> = {
  standard: async (view) => {
    await fireEvent.press(view.getByText('Target'));
    await proceed(view, 'Rekey Account');
    await choose('Continue');
  },
  reverse: async (view) => {
    await fireEvent.press(view.getByText('Remove Rekey (Return to Self)'));
    await proceed(view, 'Remove Rekey');
    await choose('Remove Rekey');
  },
  postquantum: async (view) => {
    await fireEvent.press(view.getByText('Upgrade to Post-quantum Key'));
    await proceed(view, 'Upgrade Account');
    await choose('Upgrade');
  },
  ledger: async (view) => {
    await fireEvent.press(view.getByText('Rekey to Ledger Device'));
    await proceed(view, 'Rekey to Ledger');
    await choose('Continue');
  },
  airgap: async (view) => {
    await fireEvent.press(view.getAllByText('Rekey to Airgap Signer')[0]);
    await proceed(view, 'Verify Airgap Signer');
    await fireEvent.press(view.getByText('verify'));
    await proceed(view, 'Rekey to Airgap Signer');
    await choose('Continue');
  },
};
async function finish(result: object = { confirmed: true }) {
  // The success path schedules a balance refresh, which must not outlive this.
  jest.useFakeTimers();
  try {
    await act(async () =>
      mockComplete!(true, { transactionId: 'abcdef1234', ...result })
    );
    jest.clearAllTimers();
  } finally {
    jest.useRealTimers();
  }
}
async function rekey(flow = 'standard', result?: object) {
  const view = await open();
  await flows[flow](view);
  await finish(result);
  return view;
}

const hold = (accounts: MockAccount[], activeAccountId = 'src') =>
  useWalletStore.setState({ wallet: { activeAccountId, accounts } });
/** The source is rekeyed to the target now. */
const isRekeyed = () => {
  mockRekeyInfo = { isRekeyed: true, authAddress: TARGET.address };
};
const ID = 'Transaction ID: abcdef12...';
const DONE: Record<string, [string, string]> = {
  standard: [
    'Rekey Successful',
    `Account has been rekeyed successfully!\n\n${ID}`,
  ],
  reverse: [
    'Rekey Removed',
    `Account rekey has been removed successfully!\n\nYou now have full control of this account again.\n\n${ID}`,
  ],
  postquantum: [
    'Upgrade Complete',
    `This account now signs with its post-quantum key on Voi Network. Each send costs 3x the network fee.\n\n${ID}`,
  ],
  ledger: [
    'Ledger Rekey Successful',
    `Account has been rekeyed to your Ledger device successfully!\n\n${ID}`,
  ],
  airgap: [
    'Airgap Rekey Successful',
    `Account has been rekeyed to your airgap signer successfully!\n\nFuture transactions will require signing via QR code.\n\n${ID}`,
  ],
};
/** The alert is the one that was always shown, and OK goes back. */
async function expectNoOffer(flow = 'standard') {
  const [title, message] = alerts().at(-1)!;
  expect([title, message]).toEqual(DONE[flow]);
  expect(alerts().at(-1)![2]).toEqual([
    { text: 'OK', onPress: expect.any(Function) },
  ]);
  await choose('OK');
  expect(place()).toEqual(['Settings', 'SettingsMain']);
}

beforeEach(() => {
  mockMessagingEnabled = true;
  mockSignerMode = false;
  mockRekeyInfo = { isRekeyed: false };
  mockUsable = ['src', 'tgt'];
  mockComplete = null;
  mockReadRecords.mockReset().mockResolvedValue(V3(SOURCE.address));
  hold([SOURCE, TARGET]);
  mockNetwork.setState('voi-mainnet', true);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
});

describe('the chat key cache', () => {
  it.each(['standard', 'reverse', 'postquantum', 'ledger', 'airgap'])(
    'clears only the source account once before the confirmed %s rekey alert',
    async (flow) => {
      if (flow === 'reverse') isRekeyed();
      if (flow === 'ledger') hold([SOURCE, LEDGER]);
      if (flow === 'airgap') hold([SOURCE, AIRGAP]);
      await rekey(flow);

      const clear = jest.mocked(clearCachedKey).mock;
      expect(clear.calls).toEqual([[SOURCE.address]]);
      expect(alerts().at(-1)![0]).toBe(DONE[flow][0]);
      expect(clear.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(Alert.alert).mock.invocationCallOrder.at(-1)!
      );
    }
  );

  it('keeps the cache for a submitted but unconfirmed rekey', async () => {
    await rekey('standard', { confirmed: false });
    expect(clearCachedKey).not.toHaveBeenCalled();
  });

  it('keeps the cache when confirmation is missing', async () => {
    await rekey('standard', {});
    expect(clearCachedKey).not.toHaveBeenCalled();
  });

  it('keeps the cache for a confirmed rekey on another network', async () => {
    mockNetwork.setState('algorand-mainnet', true);
    await rekey();
    expect(clearCachedKey).not.toHaveBeenCalled();
  });
});

describe('the offer to update the chat key', () => {
  it.each(['standard', 'reverse', 'postquantum'])(
    'follows a confirmed %s rekey',
    async (flow) => {
      if (flow === 'reverse') {
        isRekeyed();
        mockReadRecords.mockResolvedValue(V3(TARGET.address));
      }
      await rekey(flow);
      const [title, message] = alerts().at(-1)!;
      expect(title).toBe(DONE[flow][0]);
      expect(message).toBe(`${DONE[flow][1]}\n\n${OUT_OF_DATE}`);
      expect(buttons()).toEqual(['Later', 'Update chat key']);
      expect(mockReadRecords.mock.calls).toEqual([[SOURCE.address]]);
    }
  );

  it.each(['standard', 'postquantum'])(
    'says the old key is still in use after a %s rekey of an account with only the old registration',
    async (flow) => {
      mockReadRecords.mockResolvedValue(V1);
      await rekey(flow);
      expect(alerts().at(-1)![1]).toBe(`${DONE[flow][1]}\n\n${OLD_KEY}`);
      expect(buttons()).toEqual(['Later', 'Update chat key']);
    }
  );

  it('Later goes back, as OK does', async () => {
    await rekey();
    await choose('Later');
    expect(place()).toEqual(['Settings', 'SettingsMain']);
  });

  it('Update chat key leaves the rekey screen and opens the inbox, with its tab root beneath', async () => {
    await rekey();
    await choose('Update chat key');
    expect(place()).toEqual(['Friends', 'FriendsList', 'MessagesInbox']);
    await go('Settings', 'SettingsMain');
    expect(place()).toEqual(['Settings', 'SettingsMain']);
  });

  it('Update chat key goes back to an inbox that is open already', async () => {
    const view = await open();
    await go('Friends', 'MessagesInbox');
    await go('Friends', 'Chat');
    expect(place()).toEqual([
      'Friends',
      'FriendsList',
      'MessagesInbox',
      'Chat',
    ]);
    await act(async () => container.navigate('Main', { screen: 'Settings' }));
    await flows.standard(view);
    await finish();
    await choose('Update chat key');
    expect(place()).toEqual(['Friends', 'FriendsList', 'MessagesInbox']);
  });
});

describe('the alert is the one it always was', () => {
  it.each([
    ['ledger', LEDGER],
    ['airgap', AIRGAP],
  ])('after a %s rekey', async (flow, signer) => {
    hold([SOURCE, signer]);
    await rekey(flow);
    await expectNoOffer(flow);
  });

  it('when the rekey is not confirmed yet', async () => {
    await rekey('standard', { confirmed: false });
    expect(buttons()).toEqual(['OK']);
    expect(alerts().at(-1)![0]).not.toBe(DONE.standard[0]);
  });

  it('when no one said that it was confirmed', async () => {
    await rekey('standard', {});
    await expectNoOffer();
  });

  it.each<[string, () => void]>([
    [
      'on another network',
      () => mockNetwork.setState('algorand-mainnet', true),
    ],
    ['with messaging turned off', () => (mockMessagingEnabled = false)],
    ['when another account is active', () => hold([SOURCE, TARGET], TARGET.id)],
    ['on a signer device', () => (mockSignerMode = true)],
  ])('%s, and nothing is looked up', async (_name, arrange) => {
    arrange();
    await rekey();
    await expectNoOffer();
    expect(mockReadRecords).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    [
      'when the account has no registration',
      () => mockReadRecords.mockResolvedValue(NO_KEY),
    ],
    [
      'when the registration could not be read',
      () => mockReadRecords.mockRejectedValue(new Error('down')),
    ],
    [
      'when the registration is not known yet',
      () => mockReadRecords.mockReturnValue(new Promise(() => {})),
    ],
    [
      'when the chat key came from the key that signs now',
      () => mockReadRecords.mockResolvedValue(V3(TARGET.address)),
    ],
  ])('%s', async (_name, arrange) => {
    arrange();
    await rekey();
    await expectNoOffer();
  });

  it('when removing the rekey returns a Ledger to itself', async () => {
    hold([{ ...SOURCE, type: AccountType.LEDGER }, TARGET]);
    isRekeyed();
    mockReadRecords.mockResolvedValue(V3(TARGET.address));
    await rekey('reverse');
    await expectNoOffer('reverse');
  });

  it.each<[string, (view: View) => Promise<unknown>]>([
    [
      'when the rekey was on another network than the one active now',
      () => act(async () => mockNetwork.setState('voi-mainnet', true)),
    ],
  ])('%s', async (_name, change) => {
    mockNetwork.setState('algorand-mainnet', true);
    const view = await open();
    await flows.standard(view);
    await change(view);
    await finish();
    expect(clearCachedKey).not.toHaveBeenCalled();
    expect(mockReadRecords).toHaveBeenCalled();
    await expectNoOffer();
  });

  it('when another account became active during the signature', async () => {
    const view = await open();
    await flows.standard(view);
    await act(async () => hold([SOURCE, TARGET], TARGET.id));
    await finish();
    await expectNoOffer();
  });

  it('when the key it went to is no longer held', async () => {
    const view = await open();
    await flows.standard(view);
    mockUsable = ['src'];
    // A change of the wallet's accounts checks again what is held.
    await act(async () => hold([SOURCE, TARGET, FALCON]));
    await finish();
    await expectNoOffer();
  });
});
