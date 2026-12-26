import React from 'react';
import {
  Text,
  Pressable,
  StyleSheet,
  BackHandler,
  Linking,
  Platform,
} from 'react-native';
import { NetworkId } from '@/types/network';
import { getNetworkConfig, setCustomNetworks } from '@/services/network/config';
import { getTransactionUrl } from '@/utils/blockExplorer';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import type { SignedSummary } from '@/services/walletconnect/signedSummary';
import { act, render, fireEvent, within } from '@testing-library/react-native';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import type { ReviewBinding } from '@/services/walletconnect/reviewBinding';
import type { SigningReviewParams } from '@/services/walletconnect/signRequestController';
import {
  arrivedByLink,
  bindProposalToLink,
  clearLinkMarks,
  noteOsLink,
} from '@/services/walletconnect/returnToDapp';
import { getHeadSession } from '../headSession';
import WalletConnectHost from '../WalletConnectHost';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
// Jest never sends the native inset event that lets the provider render children.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  initialWindowMetrics: {
    insets: { top: 24, bottom: 16, left: 0, right: 0 },
    frame: { x: 0, y: 0, width: 390, height: 844 },
  },
}));
let mockLocked = false;
let mockDraw = {
  authChecked: true,
  securityUnavailable: false,
  hasPin: true,
  pinSetupResume: false,
};
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      ...mockDraw,
      isLocked: mockLocked,
      isAuthenticated: !mockLocked,
    },
  }),
}));
let mockSheetOpen = false;
jest.mock('@/components/common/SheetModal', () => ({
  isSheetOpen: () => mockSheetOpen,
}));
const mockMount = jest.fn();
const mockUnmount = jest.fn();
const mockLeave = jest.fn();
const mockGrantLeave = jest.fn();
const mockCleanup = jest.fn();
const mockClearCallbacks = jest.fn();
function MockBody({ binding }: { binding: ReviewBinding }) {
  React.useEffect(() => {
    mockMount();
    const unsubscribe = binding.onLeave(mockLeave);
    return () => {
      mockUnmount();
      mockGrantLeave();
      mockCleanup();
      mockClearCallbacks();
      unsubscribe();
    };
  }, [binding]);
  return (
    <Pressable onPress={() => binding.nav.popOrReplace('Main')}>
      <Text>Approve fixture</Text>
    </Pressable>
  );
}
jest.mock('@/screens/walletconnect/SessionProposalScreen', () => ({
  ConnectReview: (props: { binding: ReviewBinding }) => <MockBody {...props} />,
}));
jest.mock('@/screens/wallet/UniversalTransactionSigningScreen', () => ({
  TransactionReview: (props: { binding: ReviewBinding }) => (
    <MockBody {...props} />
  ),
}));
const mockStart = jest.fn();
const mockDispose = jest.fn();
jest.mock('@/services/walletconnect/signRequestController', () => ({
  SignRequestController: jest.fn(() => ({
    start: mockStart,
    dispose: mockDispose,
    leave: jest.fn(),
  })),
}));
let queue: RequestQueue;
const coordinator = { isOpen: () => true, subscribe: () => () => {} };
beforeEach(() => {
  mockLocked = false;
  mockSheetOpen = false;
  mockDraw = {
    authChecked: true,
    securityUnavailable: false,
    hasPin: true,
    pinSetupResume: false,
  };
  queue = new RequestQueue({
    coordinator,
    describeClose: () => ({
      title: 'fixture result',
      message: 'fixture message',
    }),
  });
  jest.spyOn(RequestQueue, 'getInstance').mockReturnValue(queue);
  jest
    .spyOn(RequestCoordinator, 'getInstance')
    .mockReturnValue(coordinator as unknown as RequestCoordinator);
});
afterEach(() => {
  queue.__resetForTests();
  jest.restoreAllMocks();
});
function push(kind: 'request' | 'proposal', id = 1) {
  queue.push({
    ref: { version: 2, kind, topic: 'fixture', id },
    payload: { private: 'address amount note asset' },
    firstSeenMs: Date.now(),
    dapp: { name: 'fixture dapp', url: 'https://fixture.example' },
  });
  const session = getHeadSession(queue.getSnapshot().head!, {
    queue,
    coordinator,
  });
  if (kind === 'request') session.presentReview({} as SigningReviewParams);
  return session;
}
it.each(['proposal', 'request'] as const)(
  'DEFECT %s stays mounted with the same session and binding through active lock/unlock',
  async (kind) => {
    const session = push(kind);
    const view = await render(<WalletConnectHost />);
    const binding = session.binding;
    mockLocked = true;
    await view.rerender(<WalletConnectHost />);
    mockLocked = false;
    await view.rerender(<WalletConnectHost />);
    expect(getHeadSession(session.item, { queue, coordinator })).toBe(session);
    expect(session.binding).toBe(binding);
    expect(mockMount).toHaveBeenCalledTimes(1);
    expect(mockUnmount).not.toHaveBeenCalled();
    expect(mockLeave).not.toHaveBeenCalled();
    expect(mockGrantLeave).not.toHaveBeenCalled();
    expect(mockDispose).not.toHaveBeenCalled();
    expect(mockCleanup).not.toHaveBeenCalled();
    expect(mockClearCallbacks).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('Approve fixture'));
    expect(queue.getSnapshot().result?.title).toBe(
      kind === 'request' ? 'Transaction signed' : 'Approved'
    );
    expect(mockLeave).toHaveBeenCalledTimes(1);
  }
);
it.each(['proposal', 'request'] as const)(
  'REGRESSION %s whole host unmount while locked does not end the session; remount reuses it',
  async (kind) => {
    const session = push(kind);
    const leave = jest.fn();
    session.binding.onLeave(leave);
    const view = await render(<WalletConnectHost />);
    mockLocked = true;
    await view.rerender(<WalletConnectHost />);
    await view.unmount();
    expect(leave).not.toHaveBeenCalled();
    const remount = await render(<WalletConnectHost />);
    expect(getHeadSession(session.item, { queue, coordinator })).toBe(session);
    expect(mockStart).toHaveBeenCalledTimes(kind === 'request' ? 1 : 0);
    expect(mockDispose).not.toHaveBeenCalled();
    await act(async () => {
      queue.closeHead(session.item.ref, 'expired');
    });
    expect(leave).toHaveBeenCalledTimes(1);
    await remount.unmount();
    expect(leave).toHaveBeenCalledTimes(1);
  }
);
it('DEFECT empty, head, result, dismiss, empty; result advances only with waiting', async () => {
  const view = await render(<WalletConnectHost />);
  expect(view.toJSON()).toBeNull();
  let session!: ReturnType<typeof push>;
  await act(async () => {
    session = push('proposal');
  });
  expect(view.getByText('Approve fixture')).toBeTruthy();
  await act(async () => {
    queue.closeHead(session.item.ref, 'declined');
  });
  expect(view.getByText('fixture message')).toBeTruthy();
  const dismiss = jest.spyOn(queue, 'dismissResult');
  const advance = jest.spyOn(queue, 'advance');
  await fireEvent.press(view.getByText('Done'));
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(view.toJSON()).toBeNull();
  await act(async () => {
    session = push('proposal');
    push('proposal', 2);
    queue.closeHead(session.item.ref, 'declined');
  });
  expect(view.queryByText('Done')).toBeNull();
  await fireEvent.press(view.getByText('Next request'));
  expect(advance).toHaveBeenCalledTimes(1);
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(queue.getSnapshot().head?.ref.id).toBe(2);
});
it('DEFECT request starts once across rerender and lock/unlock before params exist', async () => {
  queue.push({
    ref: { version: 2, kind: 'request', topic: 'fixture', id: 1 },
    payload: {},
    firstSeenMs: Date.now(),
  });
  const session = getHeadSession(queue.getSnapshot().head!, {
    queue,
    coordinator,
  });
  const view = await render(<WalletConnectHost />);
  expect(session.getReviewParams()).toBeNull();
  expect(mockMount).not.toHaveBeenCalled();
  await view.rerender(<WalletConnectHost />);
  mockLocked = true;
  await view.rerender(<WalletConnectHost />);
  mockLocked = false;
  await view.rerender(<WalletConnectHost />);
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(session.controller).toBeDefined();
});

it.each(
  [
    { authChecked: false },
    { securityUnavailable: true },
    { pinSetupResume: true, hasPin: false },
  ].flatMap((state) =>
    (['proposal', 'request'] as const).map((kind) => [state, kind] as const)
  )
)(
  'DEFECT host refuses drawing %j (%s): a review never drawn is not started, a drawn one leaves the queue and its review hears the end',
  async (state, kind) => {
    const drawable = { ...mockDraw };
    const session = push(kind);
    mockDraw = { ...mockDraw, ...state };
    const view = await render(<WalletConnectHost />);
    // Never drawn: nothing is rendered, started or ended.
    expect(view.toJSON()).toBeNull();
    expect(mockMount).not.toHaveBeenCalled();
    expect(session.drawn).toBe(false);
    expect(queue.getSnapshot().head).not.toBeNull();

    mockDraw = drawable;
    await view.rerender(<WalletConnectHost />);
    expect(mockMount).toHaveBeenCalledTimes(1);
    expect(session.drawn).toBe(true);

    // The app stack stops drawing: a live review nobody can see must not stay
    // open, and unmounting it alone would leave its buttons without callbacks.
    mockDraw = { ...drawable, ...state };
    await view.rerender(<WalletConnectHost />);
    expect(view.toJSON()).toBeNull();
    expect(mockUnmount).toHaveBeenCalledTimes(1);
    expect(mockLeave).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().head).toBeNull();
    expect(queue.getSnapshot().result?.title).toBe('fixture result');

    // Drawing again shows the ended request's card, never a second review.
    mockDraw = drawable;
    await view.rerender(<WalletConnectHost />);
    expect(view.getByText('fixture result')).toBeTruthy();
    expect(mockMount).toHaveBeenCalledTimes(1);
  }
);
it('DEFECT host root fills parent with opaque theme background; host never shows waiting summary', async () => {
  push('proposal');
  mockLocked = true;
  const view = await render(<WalletConnectHost />);
  const root = view.toJSON()!;
  expect(StyleSheet.flatten(root.props.style)).toMatchObject({
    ...StyleSheet.absoluteFill,
    backgroundColor: require('@/constants/themes').lightTheme.colors.background,
  });
  expect(view.queryByText('WalletConnect request waiting')).toBeNull();
});

describe('hardware back', () => {
  type BackListener = Parameters<typeof BackHandler.addEventListener>[1];
  let handlers: BackListener[];
  let removed: jest.Mock;
  beforeEach(() => {
    handlers = [];
    removed = jest.fn();
    jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, handler) => {
        handlers.push(handler);
        return { remove: removed };
      });
  });
  const press = () =>
    handlers[handlers.length - 1]({} as Parameters<BackListener>[0]);

  it('DEFECT nothing shown registers no handler, so back keeps acting on the app stack', async () => {
    await render(<WalletConnectHost />);
    expect(handlers).toHaveLength(0);
  });
  it.each(['proposal', 'request'] as const)(
    "DEFECT back on a live %s review takes the review's own leave path and is consumed",
    async (kind) => {
      push(kind);
      const view = await render(<WalletConnectHost />);
      expect(handlers.length).toBeGreaterThan(0);
      let handled: boolean | undefined;
      await act(async () => {
        handled = press();
      });
      expect(handled).toBe(true);
      expect(mockLeave).toHaveBeenCalledTimes(1);
      expect(queue.getSnapshot().head).toBeNull();
      expect(queue.getSnapshot().result?.title).toBe('fixture result');
      expect(view.getByText('fixture result')).toBeTruthy();
    }
  );
  it('DEFECT back on a result card acts as OK: it advances when others wait, else dismisses', async () => {
    let session!: ReturnType<typeof push>;
    await act(async () => {
      session = push('proposal');
      push('proposal', 2);
      queue.closeHead(session.item.ref, 'declined');
    });
    const view = await render(<WalletConnectHost />);
    const advance = jest.spyOn(queue, 'advance');
    const dismiss = jest.spyOn(queue, 'dismissResult');
    await act(async () => {
      expect(press()).toBe(true);
    });
    expect(advance).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().head?.ref.id).toBe(2);
    await act(async () => {
      queue.closeHead(queue.getSnapshot().head!.ref, 'declined');
    });
    await act(async () => {
      expect(press()).toBe(true);
    });
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(view.toJSON()).toBeNull();
  });
  it('DEFECT back while locked is consumed and changes nothing', async () => {
    push('proposal');
    mockLocked = true;
    await render(<WalletConnectHost />);
    const snapshot = queue.getSnapshot();
    expect(press()).toBe(true);
    expect(queue.getSnapshot()).toBe(snapshot);
    expect(mockLeave).not.toHaveBeenCalled();
  });
  it('DEFECT back after the wallet locks later is consumed and changes nothing (no stale unlocked handler)', async () => {
    push('proposal');
    const view = await render(<WalletConnectHost />);
    mockLocked = true;
    await view.rerender(<WalletConnectHost />);
    const snapshot = queue.getSnapshot();
    expect(press()).toBe(true);
    expect(queue.getSnapshot()).toBe(snapshot);
    expect(mockLeave).not.toHaveBeenCalled();
  });
  it('leaves back to an open sheet, which draws above the review and the card', async () => {
    const session = push('proposal');
    await render(<WalletConnectHost />);
    mockSheetOpen = true;
    const live = queue.getSnapshot();
    await act(async () => {
      expect(press()).toBe(false);
    });
    expect(queue.getSnapshot()).toBe(live);
    expect(mockLeave).not.toHaveBeenCalled();

    await act(async () => {
      queue.closeHead(session.item.ref, 'declined');
    });
    const card = queue.getSnapshot();
    expect(card.result).not.toBeNull();
    await act(async () => {
      expect(press()).toBe(false);
    });
    expect(queue.getSnapshot()).toBe(card);
  });
  it('acts on the review again once the sheet has closed', async () => {
    push('proposal');
    await render(<WalletConnectHost />);
    mockSheetOpen = true;
    await act(async () => {
      expect(press()).toBe(false);
    });
    mockSheetOpen = false;
    await act(async () => {
      expect(press()).toBe(true);
    });
    expect(mockLeave).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().head).toBeNull();
  });
  it('consumes back while locked even with a sheet open', async () => {
    push('proposal');
    mockLocked = true;
    mockSheetOpen = true;
    await render(<WalletConnectHost />);
    const snapshot = queue.getSnapshot();
    expect(press()).toBe(true);
    expect(queue.getSnapshot()).toBe(snapshot);
    expect(mockLeave).not.toHaveBeenCalled();
  });
  it('DEFECT the handler is removed when the host has nothing to show', async () => {
    const session = push('proposal');
    await render(<WalletConnectHost />);
    await act(async () => {
      queue.closeHead(session.item.ref, 'declined');
      queue.dismissResult();
    });
    expect(removed).toHaveBeenCalled();
  });
});
it('DEFECT the result card keeps clear of the status bar and home indicator', async () => {
  const session = push('proposal');
  const view = await render(<WalletConnectHost />);
  await act(async () => {
    queue.closeHead(session.item.ref, 'declined');
  });
  type Node = ReturnType<typeof view.toJSON>;
  const find = (node: Node): Node | null => {
    if (!node || Array.isArray(node) || typeof node === 'string') return null;
    const edges = (node.props as { edges?: unknown }).edges;
    if (edges) return node;
    for (const child of node.children ?? []) {
      const found = find(child as Node);
      if (found) return found;
    }
    return null;
  };
  const safe = find(view.toJSON());
  expect(safe).not.toBeNull();
  expect((safe!.props as { edges: unknown }).edges).toMatchObject({
    top: 'additive',
    bottom: 'additive',
  });
  expect(within(view.root!).getByText('fixture result')).toBeTruthy();
});

describe('the signed card', () => {
  const txId = `ABCDEFGH${'Q'.repeat(36)}WXYZ1234`;
  const summary = (
    networkId: string = NetworkId.VOI_MAINNET
  ): SignedSummary => ({
    networkId,
    total: 1,
    entries: [{ typeLabel: 'Payment', amount: '1.5 VOI', txId }],
  });
  async function showSigned(
    signed: SignedSummary,
    { name = 'Fixture dApp', waiting = 0 } = {}
  ) {
    queue.push({
      ref: { version: 2, kind: 'request', topic: 'fixture', id: 1 },
      payload: {},
      firstSeenMs: Date.now(),
      dapp: { name, url: 'https://fixture.example' },
    });
    for (let i = 0; i < waiting; i++)
      queue.push({
        ref: { version: 2, kind: 'request', topic: 'fixture', id: 10 + i },
        payload: {},
        firstSeenMs: Date.now(),
      });
    queue.finishApproved(queue.getSnapshot().head!.ref, signed);
    return render(<WalletConnectHost />);
  }
  afterEach(() => setCustomNetworks([]));

  it('DEFECT shows the type, the amount, a short id and an explorer link for the id', async () => {
    const openURL = jest
      .spyOn(Linking, 'openURL')
      .mockResolvedValue(undefined as never);
    const view = await showSigned(summary());
    expect(view.getByText('Transaction signed')).toBeTruthy();
    expect(
      view.getByText(
        `Sent to Fixture dApp on ${getNetworkConfig(NetworkId.VOI_MAINNET).name}.`
      )
    ).toBeTruthy();
    expect(view.getByText('Payment · 1.5 VOI')).toBeTruthy();
    expect(view.getByText('ID ABCDEFGH…WXYZ1234')).toBeTruthy();
    expect(
      view.getByText(
        "Fixture dApp submits it to the network. The explorer shows it once it's submitted."
      )
    ).toBeTruthy();
    expect(view.getByText('Done')).toBeTruthy();
    await fireEvent.press(view.getByText('View in explorer'));
    expect(openURL).toHaveBeenCalledWith(
      getTransactionUrl(txId, NetworkId.VOI_MAINNET)
    );
  });

  it('DEFECT a network with no explorer shows the id and no link', async () => {
    const custom = customConfig();
    setCustomNetworks([custom]);
    const view = await showSigned(summary(custom.id));
    expect(view.getByText('ID ABCDEFGH…WXYZ1234')).toBeTruthy();
    expect(view.queryByText('View in explorer')).toBeNull();
  });

  it('DEFECT says how many of the transactions this wallet signed, and marks a missing id', async () => {
    const view = await showSigned({
      networkId: NetworkId.VOI_MAINNET,
      total: 3,
      entries: [
        { typeLabel: 'Payment', amount: '1.5 VOI', txId },
        { typeLabel: 'App call', txId: null },
      ],
    });
    expect(view.getByText('2 transactions signed')).toBeTruthy();
    expect(
      view.getByText(
        'This wallet signed 2 of the 3 transactions in this request.'
      )
    ).toBeTruthy();
    expect(view.getByText('App call')).toBeTruthy();
    expect(view.getByText('ID unavailable')).toBeTruthy();
    expect(view.getAllByText('View in explorer')).toHaveLength(1);
  });

  it("DEFECT with requests waiting the button reads 'Next request' and advances", async () => {
    const view = await showSigned(summary(), { waiting: 2 });
    expect(view.queryByText('Done')).toBeNull();
    expect(view.getByText('2 more requests waiting.')).toBeTruthy();
    await fireEvent.press(view.getByText('Next request'));
    expect(queue.getSnapshot().result).toBeNull();
    expect(queue.getSnapshot().head?.ref.id).toBe(10);
  });

  it('DEFECT bidi and control characters are stripped from the dApp name', async () => {
    const view = await showSigned(summary(), {
      name: '\u202Eppad\u200F',
    });
    expect(
      view.getByText(
        `Sent to ppad on ${getNetworkConfig(NetworkId.VOI_MAINNET).name}.`
      )
    ).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).not.toMatch(/[\u202E\u200F]/);
  });
});

describe('return to the dApp', () => {
  const originalOS = Platform.OS;
  const TOPIC = 'linkedsession';
  let exitApp: jest.SpyInstance;
  let openURL: jest.SpyInstance;
  beforeEach(() => {
    clearLinkMarks();
    exitApp = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
    openURL = jest
      .spyOn(Linking, 'openURL')
      .mockResolvedValue(undefined as never);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    Platform.OS = originalOS;
    clearLinkMarks();
  });

  function pushRequest(topic: string, id: number, dapp?: object) {
    queue.push({
      ref: { version: 2, kind: 'request', topic, id },
      payload: {},
      firstSeenMs: Date.now(),
      dapp,
    });
  }

  async function showResult({
    os = 'android',
    arrived = true,
    returnScheme,
    name = 'Sample dApp',
    waiting = 0,
    linkedId = 1,
  }: {
    os?: 'ios' | 'android';
    arrived?: boolean;
    returnScheme?: string;
    name?: string;
    waiting?: number;
    linkedId?: number;
  } = {}) {
    Platform.OS = os;
    if (arrived) {
      noteOsLink(`wc:abc@2/wc?requestId=${linkedId}&sessionTopic=${TOPIC}`);
    }
    pushRequest(TOPIC, 1, {
      name,
      url: 'https://sample.example',
      ...(returnScheme ? { returnScheme } : {}),
    });
    for (let i = 0; i < waiting; i++) pushRequest('other', 10 + i);
    queue.closeHead(queue.getSnapshot().head!.ref, 'declined');
    return render(<WalletConnectHost />);
  }

  it('android, arrived by link: Back to the dApp moves the wallet back and clears the card; Done stays', async () => {
    const view = await showResult();
    expect(view.getByText('fixture result')).toBeTruthy();
    expect(view.getByText('Done')).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByText('Back to Sample dApp'));
    });
    expect(exitApp).toHaveBeenCalledTimes(1);
    expect(openURL).not.toHaveBeenCalled();
    expect(queue.getSnapshot().result).toBeNull();
  });

  it('Done beside the return clears the card and returns nowhere', async () => {
    const view = await showResult();
    await act(async () => {
      fireEvent.press(view.getByText('Done'));
    });
    expect(queue.getSnapshot().result).toBeNull();
    expect(exitApp).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });

  it('not arrived by link: only Done', async () => {
    const view = await showResult({ arrived: false });
    expect(view.queryByText(/Back to/)).toBeNull();
    expect(view.queryByText(/Return to/)).toBeNull();
    expect(view.getByText('Done')).toBeTruthy();
  });

  it('a link for another request on the same session: only Done', async () => {
    const view = await showResult({ linkedId: 2 });
    expect(view.queryByText(/Back to/)).toBeNull();
    expect(view.queryByText(/Return to/)).toBeNull();
    expect(view.getByText('Done')).toBeTruthy();
  });

  it('a request waiting: only Next request', async () => {
    const view = await showResult({ waiting: 1 });
    expect(view.queryByText(/Back to/)).toBeNull();
    expect(view.queryByText('Done')).toBeNull();
    expect(view.getByText('Next request')).toBeTruthy();
  });

  it('a request arriving while the card shows replaces the return with Next request', async () => {
    const view = await showResult();
    expect(view.getByText('Back to Sample dApp')).toBeTruthy();
    await act(async () => {
      pushRequest('other', 10);
    });
    expect(view.queryByText(/Back to/)).toBeNull();
    expect(view.queryByText('Done')).toBeNull();
    expect(view.getByText('Next request')).toBeTruthy();
  });

  it('ios with a native scheme: Back opens the scheme alone, then clears the card', async () => {
    const view = await showResult({ os: 'ios', returnScheme: 'mydapp' });
    await act(async () => {
      fireEvent.press(view.getByText('Back to Sample dApp'));
    });
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith('mydapp://');
    expect(exitApp).not.toHaveBeenCalled();
    expect(queue.getSnapshot().result).toBeNull();
  });

  it('ios: while the open is pending both buttons are disabled', async () => {
    let finish!: () => void;
    openURL.mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    const dismiss = jest.spyOn(queue, 'dismissResult');
    const view = await showResult({ os: 'ios', returnScheme: 'mydapp' });
    await act(async () => {
      fireEvent.press(view.getByText('Back to Sample dApp'));
    });
    await act(async () => {
      fireEvent.press(view.getByText('Back to Sample dApp'));
      fireEvent.press(view.getByText('Done'));
    });
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled();
    await act(async () => {
      finish();
    });
    expect(queue.getSnapshot().result).toBeNull();
  });

  it('ios: a refused open says so and the card keeps only Done', async () => {
    openURL.mockRejectedValue(new Error('Unable to open URL: mydapp://'));
    const view = await showResult({ os: 'ios', returnScheme: 'mydapp' });
    await act(async () => {
      fireEvent.press(view.getByText('Back to Sample dApp'));
    });
    expect(
      view.getByText("Couldn't open Sample dApp. Return to it yourself.")
    ).toBeTruthy();
    expect(view.queryByText(/Back to/)).toBeNull();
    expect(view.getAllByText('Done')).toHaveLength(1);
    expect(queue.getSnapshot().result).not.toBeNull();
    await act(async () => {
      fireEvent.press(view.getByText('Done'));
    });
    expect(queue.getSnapshot().result).toBeNull();
  });

  it('ios with no native scheme: a hint line, no button to return', async () => {
    const view = await showResult({ os: 'ios' });
    expect(view.getByText('Return to Sample dApp to continue.')).toBeTruthy();
    expect(view.queryByText(/Back to/)).toBeNull();
    expect(view.getByText('Done')).toBeTruthy();
  });

  it('a connected card says once to go back to the dApp', async () => {
    Platform.OS = 'ios';
    const ref = {
      version: 2,
      kind: 'proposal',
      topic: 'linkedpairing',
      id: 1,
    } as const;
    noteOsLink(`wc:${ref.topic}@2?relay-protocol=irn&symKey=${'0'.repeat(64)}`);
    bindProposalToLink(ref);
    queue.push({
      ref,
      payload: {},
      firstSeenMs: Date.now(),
      dapp: { name: 'Sample dApp' },
    });
    queue.finishApproved(ref);
    expect(arrivedByLink(ref)).toBe(true);
    const view = await render(<WalletConnectHost />);
    expect(view.getByText('Go back to Sample dApp to continue.')).toBeTruthy();
    expect(view.queryByText(/Return to/)).toBeNull();
  });

  it('bidi and control characters are stripped from the name on the button', async () => {
    const view = await showResult({ name: '\u202ESample\u200F' });
    expect(view.getByText('Back to Sample')).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).not.toMatch(/[\u202E\u200F]/);
  });

  it('a long name is cut to 24 characters', async () => {
    const view = await showResult({ name: 'A'.repeat(30) });
    expect(view.getByText(`Back to ${'A'.repeat(24)}…`)).toBeTruthy();
  });

  it('a dApp with no name is named by its host', async () => {
    const view = await showResult({ name: '' });
    expect(view.getByText('Back to sample.example')).toBeTruthy();
  });
});
