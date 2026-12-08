import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { getHeadSession } from '../headSession';
import { createHostSurface } from '../hostSurface';
import type { SigningReviewParams } from '@/services/walletconnect/signRequestController';
jest.mock('@/services/walletconnect/signRequestController', () => ({
  SignRequestController: jest.fn(() => ({
    dispose: jest.fn(),
    leave: jest.fn(),
  })),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
function setup() {
  const listeners = new Set<
    (info: {
      reason: import('@/services/walletconnect/requestCoordinator').ExitReason;
    }) => void
  >();
  const coordinator = {
    isOpen: () => true,
    subscribe: (
      _ref: unknown,
      listener: (info: {
        reason: import('@/services/walletconnect/requestCoordinator').ExitReason;
      }) => void
    ) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const queue = new RequestQueue({
    coordinator,
    describeClose: (reason) => ({ title: reason }),
  });
  for (const id of [1, 2])
    queue.push({
      ref: { version: 2, kind: 'request', topic: 'fixture', id },
      payload: {},
      firstSeenMs: 0,
    });
  const session = getHeadSession(queue.getSnapshot().head!, {
    queue,
    coordinator,
  });
  return {
    queue,
    session,
    listeners,
    surface: createHostSurface(session, queue),
  };
}
it('DEFECT presentReview stores exact params and notifies subscribers', () => {
  const h = setup();
  const listener = jest.fn();
  h.session.subscribe(listener);
  const params = {} as SigningReviewParams;
  h.surface.presentReview(params);
  expect(h.session.getReviewParams()).toBe(params);
  expect(listener).toHaveBeenCalledTimes(1);
  h.queue.__resetForTests();
});
it('DEFECT presentError uses controller copy and ends once', () => {
  const h = setup();
  const leave = jest.fn();
  h.session.binding.onLeave(leave);
  h.surface.presentError('controller error');
  expect(h.queue.getSnapshot().result).toMatchObject({
    title: 'controller error',
  });
  expect(leave).toHaveBeenCalledTimes(1);
  expect(h.session.controller?.dispose).toHaveBeenCalledTimes(1);
});
it.each([false, true])(
  'DEFECT adoptNavigation object=%s changes nothing',
  (provided) => {
    const h = setup();
    const snapshot = h.queue.getSnapshot();
    const binding = h.session.binding;
    h.surface.adoptNavigation(provided ? binding.nav : undefined);
    expect(h.queue.getSnapshot()).toBe(snapshot);
    expect(h.session.binding).toBe(binding);
    h.queue.__resetForTests();
  }
);
it('DEFECT leave retains the result card', () => {
  const h = setup();
  h.surface.presentError('controller error');
  const snapshot = h.queue.getSnapshot();
  h.surface.leave();
  expect(h.queue.getSnapshot()).toBe(snapshot);
});
it('DEFECT presentError puts title and message on the card', () => {
  const h = setup();
  h.surface.presentError('Request ended', 'Fixture message.');
  expect(h.queue.getSnapshot().result).toMatchObject({
    tone: 'ended',
    title: 'Request ended',
    message: 'Fixture message.',
  });
  h.queue.__resetForTests();
});
const summary = {
  networkId: 'voi-mainnet',
  total: 1,
  entries: [{ typeLabel: 'Payment', txId: 'ID' }],
} as never;
it.each([
  [undefined, false, 'abandoned'],
  [undefined, true, 'Transaction signed'],
  ['expired', false, 'expired'],
  ['expired', true, 'expired'],
] as const)(
  'DEFECT takeNext closes with reason %s (signed %s) as %s, never advances or touches a grant',
  async (reason, approved, title) => {
    const h = setup();
    h.session.lastReason = reason;
    const advance = jest.spyOn(h.queue, 'advance');
    const leave = jest.fn();
    h.session.binding.onLeave(leave);
    await expect(
      h.surface.takeNext(approved ? summary : undefined)
    ).resolves.toEqual({
      request: null,
      remaining: 1,
    });
    expect(h.queue.getSnapshot().result?.title).toBe(title);
    if (approved && !reason)
      expect(h.queue.getSnapshot().result?.signed).toBe(summary);
    expect(h.queue.getSnapshot().waiting).toHaveLength(1);
    expect(advance).not.toHaveBeenCalled();
    expect(leave).toHaveBeenCalledTimes(1);
  }
);

it.each(['load-failed', 'sign-failed', 'lapsed'] as const)(
  'DEFECT synchronous coordinator close %s preserves controller error',
  (reason) => {
    const h = setup();
    for (const listener of [...h.listeners]) listener({ reason });
    h.surface.presentError('controller error');
    expect(h.queue.getSnapshot().result?.title).toBe('controller error');
  }
);
