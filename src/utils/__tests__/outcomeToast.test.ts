/**
 * The Toast that says how a send ended waits until the wallet is unlocked and
 * in the foreground. The lock signal, the wipe resets and, in the last block,
 * the Toast itself are real; AppState is driven by hand, with its listeners
 * called in the order they were added, as React Native does.
 */
import { createElement } from 'react';
import { AppState, Text, type AppStateStatus } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import Toast, {
  type ToastConfig,
  type ToastShowParams,
} from 'react-native-toast-message';
import { AppLockSignal } from '@/services/secure/appLockState';
import { runWipeResets } from '@/services/wipe/gate';
import { resetOutcomeToastForTests, showOutcomeToast } from '../outcomeToast';

const VISIBLE_MS = 4500;
const outcome = (text1: string): ToastShowParams => ({
  type: 'success',
  text1,
  text2: 'Transaction TXID',
  visibilityTime: VISIBLE_MS,
  position: 'top',
});
const SENT = outcome('Sent');
const LATER = outcome('Sent later');

let appListeners: Set<(state: AppStateStatus) => void>;
let lockListeners: Set<() => void>;
/** Move the app to a state: `currentState` first, then the listeners. */
function appBecomes(state: AppStateStatus) {
  AppState.currentState = state;
  [...appListeners].forEach((listener) => listener(state));
}
const lock = () => AppLockSignal.setUnlocked(false);
const unlock = () => AppLockSignal.setUnlocked(true);

const initialState = AppState.currentState;
beforeEach(() => {
  appListeners = new Set();
  lockListeners = new Set();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, cb) => {
    appListeners.add(cb);
    return { remove: () => appListeners.delete(cb) } as never;
  });
  const subscribe = AppLockSignal.subscribe;
  jest.spyOn(AppLockSignal, 'subscribe').mockImplementation((listener) => {
    const unsubscribe = subscribe(listener);
    lockListeners.add(listener);
    return () => {
      lockListeners.delete(listener);
      unsubscribe();
    };
  });
  AppState.currentState = 'active';
  unlock();
});
afterEach(() => {
  resetOutcomeToastForTests();
  lock();
  AppState.currentState = initialState;
  jest.restoreAllMocks();
});

describe('when it is shown', () => {
  let show: jest.SpyInstance;
  beforeEach(() => {
    show = jest.spyOn(Toast, 'show').mockImplementation(() => {});
  });
  const expectNoSubscription = () => {
    expect(appListeners.size).toBe(0);
    expect(lockListeners.size).toBe(0);
  };

  it('shows at once when unlocked and active', () => {
    showOutcomeToast(SENT);
    expect(show.mock.calls).toEqual([[SENT]]);
    expectNoSubscription();
  });

  it('waits for the unlock when locked, and shows once with the same params', () => {
    lock();
    showOutcomeToast(SENT);
    expect(show).not.toHaveBeenCalled();
    unlock();
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0][0]).toBe(SENT);
  });

  it('waits for active when unlocked in the background', () => {
    appBecomes('background');
    showOutcomeToast(SENT);
    expect(show).not.toHaveBeenCalled();
    appBecomes('inactive');
    expect(show).not.toHaveBeenCalled();
    appBecomes('active');
    expect(show.mock.calls).toEqual([[SENT]]);
  });

  it('waits for the unlock when the return to the app locks the wallet', () => {
    // Added before the helper's own listener, as the one that locks is.
    appListeners.add((state) => {
      if (state === 'active') lock();
    });
    appBecomes('background');
    showOutcomeToast(SENT);
    appBecomes('inactive');
    appBecomes('active');
    expect(show).not.toHaveBeenCalled();
    unlock();
    expect(show.mock.calls).toEqual([[SENT]]);
  });

  it('waits for active when the unlock comes while still inactive', () => {
    lock();
    showOutcomeToast(SENT);
    appBecomes('inactive');
    unlock();
    expect(show).not.toHaveBeenCalled();
    appBecomes('active');
    expect(show.mock.calls).toEqual([[SENT]]);
  });

  it('shows only the latest of two that waited', () => {
    lock();
    showOutcomeToast(SENT);
    showOutcomeToast(LATER);
    unlock();
    expect(show.mock.calls).toEqual([[LATER]]);
    expectNoSubscription();
  });

  it('drops one that waits when a later one is shown at once', () => {
    lock();
    showOutcomeToast(SENT);
    // In view again, before the helper has heard of it.
    jest.spyOn(AppLockSignal, 'isUnlocked').mockReturnValue(true);
    showOutcomeToast(LATER);
    expect(show.mock.calls).toEqual([[LATER]]);
    unlock();
    appBecomes('active');
    expect(show.mock.calls).toEqual([[LATER]]);
    expectNoSubscription();
  });

  it('drops one that waits when the wallet is wiped', () => {
    lock();
    showOutcomeToast(SENT);
    expect(runWipeResets().failed).toEqual([]);
    expectNoSubscription();
    unlock();
    appBecomes('active');
    expect(show).not.toHaveBeenCalled();
  });

  it('shows nothing more, and keeps no subscription, once shown', () => {
    lock();
    showOutcomeToast(SENT);
    expect(appListeners.size).toBe(1);
    expect(lockListeners.size).toBe(1);
    unlock();
    expectNoSubscription();
    lock();
    unlock();
    appBecomes('background');
    appBecomes('active');
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe('on screen', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  // The Toast slides out on the native driver, which jest doesn't run, so its
  // text is rendered only while the Toast says it is visible.
  const config: ToastConfig = {
    success: ({ isVisible, text1 }) =>
      isVisible ? createElement(Text, null, text1) : null,
  };
  const pass = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });

  it('is there for its full time after an unlock that comes later than that time', async () => {
    await render(createElement(Toast, { config }));
    await act(async () => {
      lock();
      showOutcomeToast(SENT);
    });
    await pass(VISIBLE_MS * 2);
    expect(screen.queryByText('Sent')).toBeNull();

    await act(async () => unlock());
    await pass(VISIBLE_MS - 500);
    expect(screen.getByText('Sent')).toBeTruthy();

    await pass(500);
    expect(screen.queryByText('Sent')).toBeNull();
  });
});
