/**
 * Publishing a chat key from a screen: it is reviewed first, sent at most once,
 * and recorded as registered only when it is confirmed. The router, the signed
 * transactions and what holds a sent registration are real; the review screen,
 * the network and the messages store are stubs. As in the app, the screens are
 * in a stack inside the one that shows the review.
 */
import React, { useCallback, useEffect, useSyncExternalStore } from 'react';
import { Alert, View } from 'react-native';
import { act, cleanup, render } from '@testing-library/react-native';
import Toast from 'react-native-toast-message';
import algosdk from 'algosdk';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  useFocusEffect,
  useNavigationBuilder,
  type ParamListBase,
} from '@react-navigation/native';
import type {
  NativeStackNavigationProp,
  NativeStackNavigatorProps,
} from '@react-navigation/native-stack';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
const mockPrepare = jest.fn();
const mockWaitFor = jest.fn();
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    prepareRegistration: (address: string) => mockPrepare(address),
    waitForRegistration: (built: unknown) => mockWaitFor(built),
  },
}));
const mockSubmit = jest.fn();
jest.mock('@/services/network', () => ({
  // It has no indexer, so a registration held as sent reads as waiting.
  NetworkService: {
    getInstance: () => ({
      submitTransaction: (signed: Uint8Array[]) => mockSubmit(signed),
    }),
  },
}));
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));
const mockStore = {
  recordKeyRegistration: jest.fn(),
  fetchAllThreads: jest.fn(async () => {}),
};
jest.mock('@/store/messagesStore', () => ({
  useMessagesStore: { getState: () => mockStore },
}));

import { makeAccount } from '@/__tests__/fixtures/algorand';
import {
  FLOW_LAPSE_TITLE,
  FLOW_WITHHELD_BEFORE_SEND_MESSAGE,
  lapseEpoch,
} from '@/services/auth/flowLapse';
import {
  clearAllKeyLookupCache,
  lookupMessagingKey,
  MessagingKeyUnavailableError,
} from '@/services/messaging/keyRegistry';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import {
  awaitedRegistration,
  checkPendingRegistration,
  holdPendingRegistration,
  type BuiltRegistration,
} from '@/services/messaging/registration';
import { RegistrationPendingError } from '@/services/messaging/types';
import { getNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  clearWalletBuiltGroups,
  isWalletBuiltGroup,
  registerWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import { routeReviewBinding } from '@/services/walletconnect/reviewBinding';
import { runWipeResets } from '@/services/wipe/gate';
import {
  TransactionExpiredError,
  TransactionMaybeSubmittedError,
  TransactionRejectedError,
} from '@/types/network';
import { PENDING_TRANSACTION_ALERT } from '@/utils/errorMapping';
import { useChatKeyRegistration } from '../useChatKeyRegistration';

const NETWORK = messagingNetworkId();
const ME = makeAccount('chat-key-flow:me');
const OTHER = makeAccount('chat-key-flow:other');
const PK = Buffer.from(new Uint8Array(32).fill(5)).toString('base64');
const FAILED = "Chat key wasn't published";
const WAITING = 'Waiting for confirmation';

// The active account.
let active: string;
const accountListeners = new Set<() => void>();
const switchTo = (address: string) =>
  act(async () => {
    active = address;
    accountListeners.forEach((listener) => listener());
  });

// Headless navigator using the real StackRouter, with every route mounted.
function Nav(props: NativeStackNavigatorProps) {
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
const Root = createNavigatorFactory(Nav)();
const Friends = createNavigatorFactory(Nav)();
type ScreenProps = {
  navigation: NativeStackNavigationProp<ParamListBase>;
  route: { key: string; name: string; params?: object };
};

/** The mounted screens, and each check of the account, as 'screen:address'. */
let panels: Record<
  string,
  ReturnType<typeof useChatKeyRegistration> & {
    navigation: ScreenProps['navigation'];
  }
>;
let checks: string[];
function Panel({ navigation, route: { name } }: ScreenProps) {
  const address = useSyncExternalStore(
    useCallback((listener: () => void) => {
      accountListeners.add(listener);
      return () => accountListeners.delete(listener);
    }, []),
    () => active
  );
  const refresh = useCallback(
    () => void checks.push(`${name}:${address}`),
    [name, address]
  );
  useFocusEffect(refresh);
  const { start, isBusy } = useChatKeyRegistration(
    { id: address, address } as never,
    refresh
  );
  useEffect(() => {
    panels[name] = { start, isBusy, navigation };
  });
  return <View />;
}
const Main = () => (
  <Friends.Navigator initialRouteName="Inbox">
    <Friends.Screen name="Inbox" component={Panel as never} />
    <Friends.Screen name="Chat" component={Panel as never} />
  </Friends.Navigator>
);

/** The review as the real screen ends it, with navigation of its own. */
let review: {
  params: { transactions: string[]; title: string; walletBuiltFees: boolean };
  sign: (result: unknown) => Promise<void>;
  reject: () => Promise<void>;
  leave: () => void;
} | null;
function Review({ navigation, route }: ScreenProps) {
  useEffect(() => {
    const params = route.params as never as { callbackId: string };
    const callbacks = getNavigationCallbacks(params.callbackId)!;
    const { nav } = routeReviewBinding(navigation, route.key);
    review = {
      params: params as never,
      sign: (result) => callbacks.onSuccess!(result, nav),
      reject: () => callbacks.onReject!(nav),
      leave: () => navigation.goBack(),
    };
    return () => {
      review = null;
    };
  }, [navigation, route]);
  return <View />;
}

const container = createNavigationContainerRef<ParamListBase>();
/** The route in front, and the stack below it. */
const places = () => {
  const { routes } = container.getRootState()!;
  const inner = routes[0].state?.routes.map(({ name }) => name) ?? ['Inbox'];
  return [...inner, ...routes.slice(1).map(({ name }) => name)];
};
async function open(screen: 'Inbox' | 'Chat' = 'Chat') {
  await render(
    <NavigationContainer ref={container}>
      <Root.Navigator>
        <Root.Screen name="Main" component={Main} />
        <Root.Screen
          name="UniversalTransactionSigning"
          component={Review as never}
        />
      </Root.Navigator>
    </NavigationContainer>
  );
  if (screen === 'Chat')
    await act(async () => panels.Inbox.navigation.navigate('Chat'));
  checks = [];
}

let builds = 0;
/** A registered group of two self-payments, as the builder makes it. */
function build({ addr }: typeof ME): BuiltRegistration {
  builds += 1;
  const txns = algosdk.assignGroupID(
    ['v1', 'v3'].map((note) =>
      algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: addr,
        receiver: addr,
        amount: 0,
        note: new TextEncoder().encode(`${note}:${builds}`),
        suggestedParams: {
          fee: 1000,
          flatFee: true,
          minFee: 1000,
          firstValid: 1,
          lastValid: 200,
          genesisHash: new Uint8Array(32).fill(1),
          genesisID: 'test',
        },
      })
    )
  );
  const transactions = txns.map((txn) =>
    algosdk.bytesToBase64(algosdk.encodeUnsignedTransaction(txn))
  );
  registerWalletBuiltGroup(transactions, NETWORK);
  return {
    networkId: NETWORK,
    account: addr,
    transactions,
    pk: PK,
    auth: addr,
    fees: 2000n,
    lastValid: 200n,
  };
}
let built: BuiltRegistration;
/** What the signer gives for the group under review. */
const signed = ({ sk } = ME) => ({
  signedTransactions: review!.params.transactions.map(
    (txn) =>
      algosdk.signTransaction(
        algosdk.decodeUnsignedTransaction(algosdk.base64ToBytes(txn)),
        sk
      ).blob as Uint8Array | null
  ),
  lapseEpoch: lapseEpoch(),
});
const isLive = (group = built) =>
  isWalletBuiltGroup(group.transactions, NETWORK);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
/** Tap Enable on a screen, without waiting for what it starts. */
const tap = (screen: 'Inbox' | 'Chat' = 'Chat') =>
  act(async () => void panels[screen].start());
/** Give a result to the review, without waiting for the send. */
const finish = (result: unknown) =>
  act(async () => void review!.sign(result).catch(() => {}));

const alerts = () =>
  jest
    .mocked(Alert.alert)
    .mock.calls.map(([title, message]) => [title, message]);
const choose = (label: string) =>
  act(async () =>
    jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find(({ text }) => text === label)!.onPress!()
  );
/** The chat key recorded for an account, if any. */
const recorded = (address = ME.addr) =>
  lookupMessagingKey(address).then(
    (registration) => registration?.messagingPublicKey,
    () => undefined
  );
async function expectNothingRecorded() {
  expect(mockStore.recordKeyRegistration).not.toHaveBeenCalled();
  expect(await recorded()).toBeUndefined();
  expect(mockWaitFor).not.toHaveBeenCalled();
  expect(Toast.show).not.toHaveBeenCalled();
}

beforeEach(() => {
  active = ME.addr;
  panels = {};
  checks = [];
  review = null;
  runWipeResets();
  clearWalletBuiltGroups();
  clearAllKeyLookupCache();
  AppLockSignal.setUnlocked(true);
  setActiveNetworkResolver(() => NETWORK);
  mockPrepare.mockReset().mockImplementation(async () => {
    built = build(ME);
    return { kind: 'built', built, losesPrevious: false };
  });
  mockSubmit.mockReset().mockResolvedValue({ txId: 'TX', confirmed: true });
  mockWaitFor.mockReset().mockResolvedValue(undefined);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
});

describe('before the review', () => {
  it.each(['Inbox', 'Chat'] as const)(
    'Enable on the %s opens the review of the prepared group',
    async (screen) => {
      await open(screen);
      await tap(screen);
      expect(mockPrepare.mock.calls).toEqual([[ME.addr]]);
      expect(places().at(-1)).toBe('UniversalTransactionSigning');
      expect(review!.params).toMatchObject({
        title: 'Publish chat key',
        transactions: built.transactions,
        networkId: NETWORK,
        account: { address: ME.addr },
        walletBuiltFees: true,
      });
      expect(isLive()).toBe(true);
      expect(alerts()).toEqual([]);
      expect(mockSubmit).not.toHaveBeenCalled();
      await expectNothingRecorded();
    }
  );

  it('a key that is registered already needs no signature', async () => {
    mockPrepare.mockResolvedValue({ kind: 'registered' });
    await open();
    await tap();
    expect(review).toBeNull();
    expect(mockStore.recordKeyRegistration.mock.calls).toEqual([[ME.addr]]);
    expect(checks).toEqual([`Chat:${ME.addr}`]);
    expect(alerts()).toEqual([]);
  });

  it.each([
    [
      'what it could not check',
      new MessagingKeyUnavailableError(),
      "Couldn't check your chat key. Check your connection and try again. Nothing was signed.",
    ],
    ['any other reason as it is', new Error('No wallet.'), 'No wallet.'],
  ])('a prepare that fails says %s', async (_name, error, message) => {
    mockPrepare.mockRejectedValueOnce(error);
    await open();
    await tap();
    expect(alerts()).toEqual([[FAILED, message]]);
    expect(review).toBeNull();
    expect(checks).toEqual([]);
    expect(panels.Chat.isBusy).toBe(false);
    await tap();
    expect(review).not.toBeNull();
  });

  it('a registration that is waiting is shown as waiting', async () => {
    const error = new RegistrationPendingError();
    mockPrepare.mockRejectedValue(error);
    await open();
    await tap();
    expect(alerts()).toEqual([[WAITING, error.message]]);
    expect(checks).toEqual([`Chat:${ME.addr}`]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['another account is active', () => switchTo(OTHER.addr)],
    [
      'the screen is gone',
      () => act(async () => panels.Chat.navigation.goBack()),
    ],
    [
      'another screen is in front',
      () => act(async () => panels.Chat.navigation.push('Inbox')),
    ],
  ])('nothing opens when %s by the time it is prepared', async (_n, change) => {
    for (const outcome of ['built', 'registered', 'failed']) {
      active = ME.addr;
      const preparing = deferred<unknown>();
      mockPrepare.mockReturnValueOnce(preparing.promise);
      await open();
      await tap();
      await change();
      checks = [];
      built = build(ME);
      await act(async () =>
        outcome === 'failed'
          ? preparing.reject(new Error('late'))
          : preparing.resolve({ kind: outcome, built, losesPrevious: true })
      );
      expect(places()).not.toContain('UniversalTransactionSigning');
      if (outcome === 'built') expect(isLive()).toBe(false);
      expect(alerts()).toEqual([]);
      expect(checks).toEqual([]);
      await cleanup();
    }
  });
});

describe('when the previous chat key is not on this device', () => {
  beforeEach(async () => {
    mockPrepare.mockImplementation(async () => {
      built = build(ME);
      return { kind: 'built', built, losesPrevious: true };
    });
    await open();
    await tap();
  });

  it('asks before the review', async () => {
    expect(alerts()).toEqual([
      [
        'Older messages',
        "This device doesn't have your previous chat key. After you update, messages sent to the old key can't be read here.",
      ],
    ]);
    expect(review).toBeNull();
  });

  it('says so when an older key is carried to the new one', async () => {
    await choose('Cancel');
    jest.mocked(Alert.alert).mockClear();
    mockPrepare.mockImplementation(async () => {
      built = build(ME);
      return {
        kind: 'built',
        built,
        losesPrevious: true,
        carriesPrevious: true,
      };
    });
    await tap();
    expect(alerts()).toEqual([
      [
        'Older messages',
        "This device doesn't have your previous chat key. After you update, messages sent to the old key can't be read here.\n\nAnyone with this account's signing key will be able to read the earlier messages that this device can.",
      ],
    ]);
  });

  it('Cancel releases the group', async () => {
    await choose('Cancel');
    expect(review).toBeNull();
    expect(isLive()).toBe(false);
    expect(alerts()).toHaveLength(1);
  });

  it('Continue opens the review', async () => {
    await choose('Continue');
    expect(review!.params.transactions).toEqual(built.transactions);
    expect(isLive()).toBe(true);
  });

  it('Continue opens nothing for an account that is no longer active', async () => {
    await switchTo(OTHER.addr);
    await choose('Continue');
    expect(review).toBeNull();
    expect(isLive()).toBe(false);
    expect(alerts()).toHaveLength(1);
  });

  it('Continue says so when the time to review ran out', async () => {
    clearWalletBuiltGroups();
    await choose('Continue');
    expect(review).toBeNull();
    expect(alerts().at(-1)).toEqual([
      FAILED,
      "The review couldn't be opened. Nothing was signed. Try again.",
    ]);
  });
});

describe('after the review', () => {
  beforeEach(async () => {
    await open();
    await tap();
    checks = [];
  });

  it('sends what was signed, and records it only once it is confirmed', async () => {
    const sending = deferred<{ txId: string; confirmed: boolean }>();
    mockSubmit.mockReturnValue(sending.promise);
    const waiting = deferred<void>();
    mockWaitFor.mockReturnValue(waiting.promise);
    const result = signed();
    await finish(result);

    expect(mockSubmit.mock.calls).toEqual([[result.signedTransactions]]);
    await expectNothingRecorded();
    expect(await checkPendingRegistration(ME.addr)).toBe('waiting');
    expect(places().at(-1)).toBe('UniversalTransactionSigning');

    await act(async () => sending.resolve({ txId: 'TX', confirmed: true }));
    expect(await recorded()).toBe(PK);
    expect(mockStore.recordKeyRegistration.mock.calls).toEqual([[ME.addr]]);
    expect(await checkPendingRegistration(ME.addr)).toBe('none');
    expect(Toast.show).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([]);
    // Back on the same chat, which checks the account again.
    expect(places()).toEqual(['Inbox', 'Chat']);
    expect(checks).toEqual([`Chat:${ME.addr}`]);
    expect(panels.Chat.isBusy).toBe(false);

    // The messages are read, and the account checked again, once the records
    // show the key.
    expect(awaitedRegistration(ME.addr)).toMatchObject({ pk: PK });
    expect(mockWaitFor.mock.calls).toEqual([[built]]);
    expect(mockStore.fetchAllThreads).not.toHaveBeenCalled();
    await act(async () => waiting.resolve());
    expect(mockStore.fetchAllThreads.mock.calls).toEqual([[ME.addr]]);
    expect(checks).toEqual([`Chat:${ME.addr}`, `Chat:${ME.addr}`]);
  });

  it('says so after the unlock when the app locked while it was sent', async () => {
    const sending = deferred<{ txId: string; confirmed: boolean }>();
    mockSubmit.mockReturnValue(sending.promise);
    await finish(signed());
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    await act(async () => AppLockSignal.setUnlocked(false));
    await act(async () => sending.resolve({ txId: 'TX', confirmed: true }));
    expect(mockStore.recordKeyRegistration.mock.calls).toEqual([[ME.addr]]);
    expect(Toast.show).not.toHaveBeenCalled();
    await act(async () => AppLockSignal.setUnlocked(true));
    expect(Toast.show).toHaveBeenCalledTimes(1);
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ text1: 'Chat key published' })
    );
  });

  it('holds it as sent, with no wait before the submit', async () => {
    let held: unknown;
    mockSubmit.mockImplementation(async () => {
      held = checkPendingRegistration(ME.addr);
      return { txId: 'TX', confirmed: false };
    });
    await act(async () => {
      void review!.sign(signed());
      expect(mockSubmit).toHaveBeenCalledTimes(1);
    });
    await expect(held).resolves.toBe('waiting');
  });

  it.each<[string, () => unknown, string]>([
    [
      'was not confirmed in time',
      () => ({ txId: 'TX', confirmed: false }),
      PENDING_TRANSACTION_ALERT.title,
    ],
    [
      'may have been sent',
      () => Promise.reject(new TransactionMaybeSubmittedError()),
      'May Have Been Sent',
    ],
    [
      'ended with an error that does not say',
      () => Promise.reject(new Error('Transaction failed: odd')),
      PENDING_TRANSACTION_ALERT.title,
    ],
  ])('keeps waiting when it %s', async (_name, outcome, title) => {
    mockSubmit.mockImplementation(async () => outcome());
    await finish(signed());
    expect(alerts()).toEqual([[title, expect.any(String)]]);
    await expectNothingRecorded();
    expect(await checkPendingRegistration(ME.addr)).toBe('waiting');
    expect(places()).toEqual(['Inbox', 'Chat']);
    expect(checks).toEqual([`Chat:${ME.addr}`]);
  });

  const submits = (error: Error) => () => {
    mockSubmit.mockRejectedValue(error);
    return signed();
  };
  const without = (change: (result: ReturnType<typeof signed>) => unknown) => {
    const result = signed();
    change(result);
    return result;
  };
  it.each<[string, () => unknown, number, string, string | RegExp]>([
    [
      'the node rejects it',
      submits(new TransactionRejectedError('TX', 'overspend')),
      1,
      FAILED,
      /./,
    ],
    [
      'it expired',
      submits(new TransactionExpiredError('TX', 200n)),
      1,
      FAILED,
      /./,
    ],
    [
      'the app locked after it was signed',
      () =>
        without(() => {
          AppLockSignal.setUnlocked(false);
          AppLockSignal.setUnlocked(true);
        }),
      0,
      FLOW_LAPSE_TITLE,
      FLOW_WITHHELD_BEFORE_SEND_MESSAGE,
    ],
    [
      'the network changed after it was signed',
      () => without(() => setActiveNetworkResolver(() => 'algorand-mainnet')),
      0,
      FAILED,
      /^The network changed to Algorand/,
    ],
    [
      'a transaction was not signed',
      () => without((result) => (result.signedTransactions[1] = null)),
      0,
      FAILED,
      /declined to sign/,
    ],
    [
      'another key signed it',
      () => signed(OTHER),
      0,
      FAILED,
      /not the ones that were reviewed/,
    ],
    ['there is no result', () => undefined, 0, FAILED, /Nothing was sent/],
  ])('ends when %s', async (_name, result, sends, title, message) => {
    await finish(result());
    expect(mockSubmit).toHaveBeenCalledTimes(sends);
    expect(alerts()).toEqual([
      [
        title,
        typeof message === 'string' ? message : expect.stringMatching(message),
      ],
    ]);
    await expectNothingRecorded();
    expect(await checkPendingRegistration(ME.addr)).toBe('none');
    expect(places()).toEqual(['Inbox', 'Chat']);
  });

  it('checks what was signed before anything else', async () => {
    const result = signed(OTHER);
    AppLockSignal.setUnlocked(false);
    AppLockSignal.setUnlocked(true);
    setActiveNetworkResolver(() => 'algorand-mainnet');
    await finish(result);
    expect(alerts()).toEqual([[FAILED, expect.stringMatching(/reviewed/)]]);
  });

  it('is not sent while another one for the account may land', async () => {
    holdPendingRegistration(build(ME));
    await finish(signed());
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(alerts()).toEqual([
      [WAITING, new RegistrationPendingError().message],
    ]);
    expect(await checkPendingRegistration(ME.addr)).toBe('waiting');
  });

  it.each(['reject', 'leave'] as const)(
    'a %s releases the group, and the next tap builds another',
    async (how) => {
      const first = built;
      await act(async () => void review![how]());
      expect(places()).toEqual(['Inbox', 'Chat']);
      expect(isLive(first)).toBe(false);
      expect(alerts()).toEqual([]);
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(await checkPendingRegistration(ME.addr)).toBe('none');

      await tap();
      expect(built).not.toBe(first);
      expect(review!.params.transactions).toEqual(built.transactions);
    }
  );

  it.each(['during the review', 'while it is sent'])(
    'is recorded for its own account after a switch %s',
    async (when) => {
      const sending = deferred<{ txId: string; confirmed: boolean }>();
      mockSubmit.mockReturnValue(sending.promise);
      if (when === 'during the review') await switchTo(OTHER.addr);
      await finish(signed());
      if (when !== 'during the review') await switchTo(OTHER.addr);
      expect(await checkPendingRegistration(OTHER.addr)).toBe('none');
      expect(await checkPendingRegistration(ME.addr)).toBe('waiting');
      checks = [];
      await act(async () => sending.resolve({ txId: 'TX', confirmed: true }));

      expect(await recorded()).toBe(PK);
      expect(await recorded(OTHER.addr)).toBeUndefined();
      expect(mockStore.recordKeyRegistration.mock.calls).toEqual([[ME.addr]]);
      expect(mockStore.fetchAllThreads.mock.calls).toEqual([[ME.addr]]);
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          text2: expect.stringContaining(ME.addr.slice(0, 4)),
        })
      );
      // The screen shows the active account.
      expect(checks).toEqual([`Chat:${OTHER.addr}`]);
    }
  );

  it.each([
    ['another account is active', () => switchTo(OTHER.addr)],
    [
      'another screen is in front',
      () => act(async () => panels.Chat.navigation.push('Inbox')),
    ],
  ])('does not check again for it once %s', async (_name, change) => {
    const waiting = deferred<void>();
    mockWaitFor.mockReturnValue(waiting.promise);
    await finish(signed());
    await change();
    checks = [];
    await act(async () => waiting.resolve());
    expect(checks).toEqual([]);
    expect(mockStore.fetchAllThreads.mock.calls).toEqual([[ME.addr]]);
  });

  it('checks again when the user was back before it ended', async () => {
    mockWaitFor.mockReturnValue(new Promise(() => {}));
    const sending = deferred<{ txId: string; confirmed: boolean }>();
    mockSubmit.mockReturnValue(sending.promise);
    await finish(signed());
    await act(async () => review!.leave());
    checks = [];
    await act(async () => sending.resolve({ txId: 'TX', confirmed: true }));
    expect(places()).toEqual(['Inbox', 'Chat']);
    expect(checks).toEqual([`Chat:${ME.addr}`]);
  });
});

describe('a second tap', () => {
  it.each(['Inbox', 'Chat'] as const)(
    'on the %s starts nothing while one is prepared or sent',
    async (second) => {
      const preparing = deferred<void>();
      const prepare = mockPrepare.getMockImplementation()!;
      mockPrepare.mockImplementation(async () => {
        await preparing.promise;
        return prepare();
      });
      const sending = deferred<{ txId: string; confirmed: boolean }>();
      mockSubmit.mockReturnValue(sending.promise);
      await open();
      await tap();
      expect(panels[second].isBusy).toBe(true);
      await tap(second);
      await act(async () => preparing.resolve());
      expect(mockPrepare).toHaveBeenCalledTimes(1);
      expect(panels[second].isBusy).toBe(false);

      await finish(signed());
      expect(panels[second].isBusy).toBe(true);
      await act(async () => review!.leave());
      await tap(second);
      expect(mockPrepare).toHaveBeenCalledTimes(1);
      expect(mockSubmit).toHaveBeenCalledTimes(1);
      await act(async () => sending.resolve({ txId: 'TX', confirmed: true }));
      expect(panels[second].isBusy).toBe(false);
    }
  );
});
