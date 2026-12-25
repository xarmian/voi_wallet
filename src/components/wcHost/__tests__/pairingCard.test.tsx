// The card for a followed v1 link: what it says in each phase, when the host
// draws it, and what its buttons and hardware back do.
import React from 'react';
import { AccessibilityInfo, BackHandler, StyleSheet, Text } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import type { V1PairingState } from '@/services/walletconnect/v1/types';
import { setCovered } from '@/utils/lockCover';
import { fakePairing } from './fakePairing';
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
const drawable = {
  authChecked: true,
  securityUnavailable: false,
  hasPin: true,
  pinSetupResume: false,
};
let mockLocked = false;
let mockDraw = drawable;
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
function MockReview() {
  return <Text>Review fixture</Text>;
}
jest.mock('@/screens/walletconnect/SessionProposalScreen', () => ({
  ConnectReview: () => <MockReview />,
}));
jest.mock('@/screens/wallet/UniversalTransactionSigningScreen', () => ({
  TransactionReview: () => null,
}));
let mockConnections: ReturnType<typeof fakePairing>;
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: { getInstance: () => mockConnections },
}));

const CONNECTING: V1PairingState = { phase: 'connecting' };
const UNREACHABLE: V1PairingState = { phase: 'failed', reason: 'unreachable' };
const UNANSWERED: V1PairingState = { phase: 'failed', reason: 'unanswered' };
const TITLE = 'Connecting to the website';

type BackListener = Parameters<typeof BackHandler.addEventListener>[1];
let queue: RequestQueue;
let backHandlers: BackListener[];
const coordinator = { isOpen: () => true, subscribe: () => () => {} };

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask'] });
  mockLocked = false;
  mockSheetOpen = false;
  mockDraw = drawable;
  mockConnections = fakePairing();
  queue = new RequestQueue({
    coordinator,
    describeClose: () => ({ title: 'fixture result', message: 'fixture' }),
  });
  jest.spyOn(RequestQueue, 'getInstance').mockReturnValue(queue);
  jest
    .spyOn(RequestCoordinator, 'getInstance')
    .mockReturnValue(coordinator as unknown as RequestCoordinator);
  backHandlers = [];
  jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      backHandlers.push(handler);
      return {
        remove: () => {
          backHandlers = backHandlers.filter((held) => held !== handler);
        },
      };
    });
});
afterEach(() => {
  setCovered(false);
  queue.__resetForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const show = (state: V1PairingState) =>
  act(async () => mockConnections.set(state));
const pass = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });
const push = () => {
  const ref = {
    version: 1,
    kind: 'proposal',
    topic: 'fixture',
    id: 1,
  } as const;
  queue.push({ ref, payload: {}, firstSeenMs: Date.now() });
  return ref;
};
/** As React Native does: the newest handler first, until one takes it. */
const pressBack = async () => {
  let taken: boolean | null | undefined = false;
  await act(async () => {
    for (const handler of [...backHandlers].reverse()) {
      taken = handler({} as Parameters<BackListener>[0]);
      if (taken) return;
    }
  });
  return taken;
};

it('says that it is connecting once that has taken a moment, and cancels', async () => {
  const view = await render(<WalletConnectHost />);
  await show(CONNECTING);
  await pass(399);
  expect(view.toJSON()).toBeNull();
  expect(backHandlers).toHaveLength(0);
  await pass(1);
  expect(view.getByText(TITLE)).toBeTruthy();
  expect(view.getByText('This can take a few seconds.')).toBeTruthy();
  expect(view.queryByText('Try again')).toBeNull();
  expect(view.queryByText('Close')).toBeNull();
  expect(StyleSheet.flatten(view.toJSON()!.props.style)).toMatchObject({
    ...StyleSheet.absoluteFill,
    backgroundColor: require('@/constants/themes').lightTheme.colors.background,
  });

  await fireEvent.press(view.getByText('Cancel'));
  expect(mockConnections.cancelPairing).toHaveBeenCalledTimes(1);
  expect(view.toJSON()).toBeNull();
});

it('draws nothing for a link that is answered at once, and waits anew for the next', async () => {
  const view = await render(<WalletConnectHost />);
  await show(CONNECTING);
  await pass(300);
  await show(null);
  await pass(1_000);
  expect(view.toJSON()).toBeNull();
  await show(CONNECTING);
  await pass(1_000);
  expect(view.getByText(TITLE)).toBeTruthy();
  await show(null);
  await show(CONNECTING);
  expect(view.toJSON()).toBeNull();
});

it.each([
  [
    UNREACHABLE,
    "Couldn't connect",
    'Check your internet connection, then try again.',
  ],
  [
    UNANSWERED,
    'No answer from the website',
    'Go back to the website and start connecting again there.',
  ],
])(
  'says why %j ended, tries again and closes',
  async (state, title, message) => {
    const view = await render(<WalletConnectHost />);
    await show(state);
    expect(view.getByText(title)).toBeTruthy();
    expect(view.getByText(message)).toBeTruthy();
    expect(view.queryByText('Cancel')).toBeNull();

    await pass(1_000);
    await fireEvent.press(view.getByText('Try again'));
    expect(mockConnections.retryPairing).toHaveBeenCalledTimes(1);
    // The card stays: it does not blink out for the moment a new link waits.
    expect(view.getByText(TITLE)).toBeTruthy();

    await show(state);
    await fireEvent.press(view.getByText('Close'));
    expect(mockConnections.cancelPairing).toHaveBeenCalledTimes(1);
    expect(view.toJSON()).toBeNull();
  }
);

it('draws a new icon tile when it fails: Android squares the corners of one that gets its background later', async () => {
  const view = await render(<WalletConnectHost />);
  // The tile is drawn right before the title.
  const tile = () => {
    const title = view.getByRole('header');
    const drawn = title.parent!.children;
    return drawn[drawn.indexOf(title) - 1] as typeof title;
  };
  await show(CONNECTING);
  await pass(400);
  const connecting = tile();
  expect(tile()).toBe(connecting);
  expect(StyleSheet.flatten(connecting.props.style).borderRadius).toBeDefined();
  await show(UNREACHABLE);
  expect(tile()).not.toBe(connecting);
  expect(StyleSheet.flatten(tile().props.style)).toMatchObject({
    borderRadius: StyleSheet.flatten(connecting.props.style).borderRadius,
    backgroundColor: expect.any(String),
  });
});

it('comes after a review and its result', async () => {
  const view = await render(<WalletConnectHost />);
  let ref!: ReturnType<typeof push>;
  await act(async () => {
    ref = push();
  });
  await show(UNREACHABLE);
  expect(view.getByText('Review fixture')).toBeTruthy();
  expect(view.queryByText("Couldn't connect")).toBeNull();
  await act(async () => {
    queue.closeHead(ref, 'declined');
  });
  expect(view.getByText('fixture result')).toBeTruthy();
  expect(view.queryByText("Couldn't connect")).toBeNull();
  // Back is the result's while that is shown.
  expect(await pressBack()).toBe(true);
  expect(mockConnections.cancelPairing).not.toHaveBeenCalled();
  expect(view.queryByText('fixture result')).toBeNull();
  expect(view.getByText("Couldn't connect")).toBeTruthy();
});

it('gives way to a request that arrives', async () => {
  const view = await render(<WalletConnectHost />);
  await show(CONNECTING);
  await pass(400);
  await act(async () => {
    push();
  });
  expect(view.getByText('Review fixture')).toBeTruthy();
  expect(view.queryByText(TITLE)).toBeNull();
});

it.each([
  { authChecked: false },
  { securityUnavailable: true },
  { pinSetupResume: true, hasPin: false },
])('is not drawn while the host may not draw (%j)', async (state) => {
  mockDraw = { ...drawable, ...state };
  const view = await render(<WalletConnectHost />);
  await show(CONNECTING);
  await pass(1_000);
  expect(view.toJSON()).toBeNull();
  await show(UNREACHABLE);
  expect(view.toJSON()).toBeNull();
  expect(backHandlers).toHaveLength(0);
});

describe('hardware back', () => {
  it.each([CONNECTING, UNREACHABLE])(
    'does what the last button of %j does',
    async (state) => {
      const view = await render(<WalletConnectHost />);
      await show(state);
      await pass(400);
      expect(await pressBack()).toBe(true);
      expect(mockConnections.cancelPairing).toHaveBeenCalledTimes(1);
      expect(view.toJSON()).toBeNull();
      expect(backHandlers).toHaveLength(0);
    }
  );

  it('does nothing under the lock, where the card is drawn but covered', async () => {
    mockLocked = true;
    const view = await render(<WalletConnectHost />);
    await show(UNREACHABLE);
    expect(view.getByText("Couldn't connect")).toBeTruthy();
    expect(await pressBack()).toBe(true);
    expect(mockConnections.cancelPairing).not.toHaveBeenCalled();
  });

  it('is left to an open sheet', async () => {
    await render(<WalletConnectHost />);
    await show(UNREACHABLE);
    mockSheetOpen = true;
    expect(await pressBack()).toBe(false);
    expect(mockConnections.cancelPairing).not.toHaveBeenCalled();
  });
});

describe('a screen reader', () => {
  const announced = () =>
    jest
      .mocked(AccessibilityInfo.announceForAccessibilityWithOptions)
      .mock.calls.map(([message]) => message);
  beforeEach(() => {
    jest
      .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
      .mockImplementation(() => {});
  });

  it('gets a header, a live region and each phase in words', async () => {
    const view = await render(<WalletConnectHost />);
    await show(CONNECTING);
    await pass(400);
    expect(view.getByText(TITLE).props.accessibilityRole).toBe('header');
    await show(UNREACHABLE);
    const title = view.getByText("Couldn't connect");
    expect(title.props.accessibilityRole).toBe('header');
    let region = title.parent;
    while (region && region.props.accessibilityLiveRegion !== 'polite')
      region = region.parent;
    expect(region).not.toBeNull();
    expect(announced()).toEqual([
      'Connecting to the website. This can take a few seconds.',
      "Couldn't connect. Check your internet connection, then try again.",
    ]);
  });

  it('hears nothing of a card under the lock cover until that lifts', async () => {
    mockLocked = true;
    setCovered(true);
    const view = await render(<WalletConnectHost />);
    await show(UNANSWERED);
    expect(announced()).toEqual([]);
    mockLocked = false;
    await act(async () => setCovered(false));
    await view.rerender(<WalletConnectHost />);
    expect(announced()).toHaveLength(1);
  });
});
