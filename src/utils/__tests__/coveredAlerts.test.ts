/**
 * Alerts wait while the lock cover is up or the app is in the background, and
 * an open alert's buttons do nothing over the lock screen. The cover, the lock
 * signal and the wipe resets are real; AppState is driven by hand, with its
 * listeners called in the order they were added, as React Native does.
 */
import {
  Alert,
  AppState,
  Platform,
  type AlertButton,
  type AppStateStatus,
} from 'react-native';
import { AppLockSignal } from '@/services/secure/appLockState';
import { runWipeResets } from '@/services/wipe/gate';
import { resetCoverForTests, setCovered } from '../lockCover';
import * as lockCover from '../lockCover';
import {
  installCoveredAlerts,
  resetCoveredAlertsForTests,
  showAlertOverLock,
} from '../coveredAlerts';

const DELAY_MS = 300;

let appListeners: Set<(state: AppStateStatus) => void>;
/** Listeners on the cover and the lock signal, beside the AppState ones. */
let otherListeners: Set<() => void>;
/** Move the app to a state: `currentState` first, then the listeners. */
function appBecomes(state: AppStateStatus) {
  AppState.currentState = state;
  [...appListeners].forEach((listener) => listener(state));
}
const unlock = () => {
  AppLockSignal.setUnlocked(true);
  setCovered(false);
};
const lock = () => {
  AppLockSignal.setUnlocked(false);
  setCovered(true);
};
const pass = (ms = DELAY_MS) => jest.advanceTimersByTime(ms);

/** The native alert, as the wrapper sees it. */
let native: jest.SpyInstance<void, Parameters<typeof Alert.alert>>;
const shownTitles = () => native.mock.calls.map(([title]) => title);
/** Press a button of the `index`th alert shown. */
const press = (index: number, text: string, value?: string) =>
  native.mock.calls[index][2]
    ?.find((button) => button.text === text)
    ?.onPress?.(value);

function countListeners(
  target: { subscribe: (listener: () => void) => () => void },
  original: (listener: () => void) => () => void
) {
  jest.spyOn(target, 'subscribe').mockImplementation((listener) => {
    const unsubscribe = original(listener);
    const entry = () => {};
    otherListeners.add(entry);
    return () => {
      otherListeners.delete(entry);
      unsubscribe();
    };
  });
}
const expectNothingLeft = () => {
  expect(appListeners.size).toBe(0);
  expect(otherListeners.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
};

const initialState = AppState.currentState;
beforeEach(() => {
  jest.useFakeTimers();
  appListeners = new Set();
  otherListeners = new Set();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, cb) => {
    appListeners.add(cb);
    return { remove: () => appListeners.delete(cb) } as never;
  });
  countListeners(AppLockSignal, AppLockSignal.subscribe);
  const coverTarget = { subscribe: lockCover.subscribeCovered };
  countListeners(coverTarget, lockCover.subscribeCovered);
  jest
    .spyOn(lockCover, 'subscribeCovered')
    .mockImplementation((listener) => coverTarget.subscribe(listener));
  native = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  AppState.currentState = 'active';
  unlock();
  installCoveredAlerts();
});
afterEach(() => {
  resetCoveredAlertsForTests();
  resetCoverForTests();
  AppLockSignal.setUnlocked(false);
  AppState.currentState = initialState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('uncovered and active', () => {
  it('shows at once with the same arguments, and the buttons run', () => {
    const onPress = jest.fn();
    const onDismiss = jest.fn();
    const options = { cancelable: true, onDismiss };
    Alert.alert('Title', 'Body', [{ text: 'OK', onPress }], options);

    expect(native.mock.calls).toEqual([
      [
        'Title',
        'Body',
        [{ text: 'OK', onPress: expect.any(Function) }],
        options,
      ],
    ]);
    expect(native.mock.calls[0][3]).toBe(options);
    press(0, 'OK', 'typed');
    expect(onPress.mock.calls).toEqual([['typed']]);
    expectNothingLeft();
  });

  it('adds no argument that was not given', () => {
    Alert.alert('Title');
    Alert.alert('Title', 'Body');
    expect(native.mock.calls).toEqual([['Title'], ['Title', 'Body']]);
  });

  it('shows at once while inactive, as behind a system prompt', () => {
    appBecomes('inactive');
    Alert.alert('Title');
    expect(shownTitles()).toEqual(['Title']);
  });

  it("leaves the caller's buttons as they were", () => {
    const ok = Object.freeze({ text: 'OK', onPress: jest.fn() });
    const cancel = Object.freeze({
      text: 'Cancel',
      style: 'cancel' as const,
      onPress: jest.fn(),
    });
    const plain = Object.freeze({ text: 'Later' });
    const buttons = Object.freeze([ok, cancel, plain]);
    Alert.alert('Title', 'Body', buttons as unknown as AlertButton[]);

    expect(buttons).toEqual([ok, cancel, plain]);
    const passed = native.mock.calls[0][2];
    expect(passed?.[1]).toBe(cancel);
    expect(passed?.[2]).toBe(plain);
  });
});

describe('raised while covered', () => {
  it('waits for the unlock and the delay, then shows exactly once', () => {
    lock();
    Alert.alert('Title', 'Body');
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();
    expect(appListeners.size).toBe(1);
    expect(otherListeners.size).toBe(2);

    unlock();
    pass(DELAY_MS - 1);
    expect(native).not.toHaveBeenCalled();
    pass(1);
    expect(native.mock.calls).toEqual([['Title', 'Body']]);
    expectNothingLeft();

    lock();
    unlock();
    pass(DELAY_MS * 10);
    expect(native).toHaveBeenCalledTimes(1);
  });

  it('shows every one that waited, in order', () => {
    lock();
    Alert.alert('First');
    Alert.alert('Second');
    expect(native).not.toHaveBeenCalled();
    unlock();
    pass();
    expect(shownTitles()).toEqual(['First', 'Second']);
    expectNothingLeft();
  });

  it('does not show when the cover drops with the wallet still locked', () => {
    lock();
    Alert.alert('Title');
    // The storage recovery screen: no cover, and no unlock either.
    setCovered(false);
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();

    setCovered(true);
    unlock();
    pass();
    expect(shownTitles()).toEqual(['Title']);
  });

  it('waits for the next unlock when covered again within the delay', () => {
    lock();
    Alert.alert('Title');
    unlock();
    pass(DELAY_MS - 1);
    lock();
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();

    unlock();
    pass();
    expect(shownTitles()).toEqual(['Title']);
  });

  it('waits the full delay after the last time the cover lifted', () => {
    lock();
    Alert.alert('Title');
    unlock();
    pass(DELAY_MS - 1);
    lock();
    unlock();
    pass(DELAY_MS - 1);
    expect(native).not.toHaveBeenCalled();
    pass(1);
    expect(shownTitles()).toEqual(['Title']);
  });
});

describe('raised in the background', () => {
  it('shows on the return to an unlocked wallet', () => {
    appBecomes('background');
    Alert.alert('Title');
    pass(DELAY_MS * 10);
    appBecomes('inactive');
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();

    appBecomes('active');
    pass();
    expect(shownTitles()).toEqual(['Title']);
    expectNothingLeft();
  });

  it('waits for the unlock when the return locks the wallet', () => {
    // Added before the wrapper's own listener, as the one that locks is. The
    // cover follows on the next render.
    const locks = (state: AppStateStatus) => {
      if (state !== 'active') return;
      AppLockSignal.setUnlocked(false);
      setTimeout(() => setCovered(true), 16);
    };
    appListeners.add(locks);
    appBecomes('background');
    Alert.alert('Title');
    appBecomes('active');
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();

    unlock();
    pass();
    expect(shownTitles()).toEqual(['Title']);
  });

  it('needs only the return when the wallet was never unlocked', () => {
    AppLockSignal.setUnlocked(false);
    appBecomes('background');
    Alert.alert('Title');
    expect(native).not.toHaveBeenCalled();
    appBecomes('active');
    pass();
    expect(shownTitles()).toEqual(['Title']);
  });
});

describe('open when the cover comes up', () => {
  it('runs no destructive button, and comes back after the unlock', () => {
    const onPress = jest.fn();
    Alert.alert('Remove?', 'Body', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress },
    ]);
    lock();
    press(0, 'Remove');
    expect(onPress).not.toHaveBeenCalled();
    expect(native).toHaveBeenCalledTimes(1);

    unlock();
    pass();
    expect(shownTitles()).toEqual(['Remove?', 'Remove?']);
    expect(onPress).not.toHaveBeenCalled();
    press(1, 'Remove');
    expect(onPress).toHaveBeenCalledTimes(1);
    expectNothingLeft();
  });

  it('is guarded again after it came back', () => {
    const onPress = jest.fn();
    Alert.alert('Remove?', 'Body', [{ text: 'Remove', onPress }]);
    for (const index of [0, 1]) {
      lock();
      press(index, 'Remove');
      unlock();
      pass();
    }
    expect(onPress).not.toHaveBeenCalled();
    press(2, 'Remove');
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('runs a cancel button at once', () => {
    const onPress = jest.fn();
    Alert.alert('Remove?', 'Body', [
      { text: 'Cancel', style: 'cancel', onPress },
    ]);
    lock();
    press(0, 'Cancel');
    expect(onPress).toHaveBeenCalledTimes(1);
    unlock();
    pass();
    expect(native).toHaveBeenCalledTimes(1);
  });
});

describe('a wipe', () => {
  it('drops the ones that wait', () => {
    lock();
    Alert.alert('First');
    Alert.alert('Second');
    expect(runWipeResets().failed).toEqual([]);
    expectNothingLeft();
    unlock();
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();
  });

  it('drops one that is waiting out the delay', () => {
    lock();
    Alert.alert('Title');
    unlock();
    pass(DELAY_MS - 1);
    runWipeResets();
    expectNothingLeft();
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();
  });
});

describe('showAlertOverLock', () => {
  it('shows while covered, and its buttons run while covered', () => {
    const onPress = jest.fn();
    const buttons = [{ text: 'OK', onPress }];
    const options = { cancelable: false };
    lock();
    showAlertOverLock('Title', 'Body', buttons, options);
    expect(native.mock.calls).toEqual([['Title', 'Body', buttons, options]]);
    press(0, 'OK');
    expect(onPress).toHaveBeenCalledTimes(1);
    expectNothingLeft();
  });

  it('waits for the return from the background, but not for the unlock', () => {
    const onPress = jest.fn();
    appBecomes('background');
    showAlertOverLock('Title', 'Body', [{ text: 'OK', onPress }]);
    pass(DELAY_MS * 10);
    expect(native).not.toHaveBeenCalled();

    lock();
    appBecomes('active');
    pass();
    expect(shownTitles()).toEqual(['Title']);
    press(0, 'OK');
    expect(onPress).toHaveBeenCalledTimes(1);
    expectNothingLeft();
  });

  it('shows before one that waits for the unlock', () => {
    appBecomes('background');
    Alert.alert('Waits');
    showAlertOverLock('Over the lock');
    expect(native).not.toHaveBeenCalled();
    lock();
    appBecomes('active');
    pass();
    expect(shownTitles()).toEqual(['Over the lock']);
    unlock();
    pass();
    expect(shownTitles()).toEqual(['Over the lock', 'Waits']);
    expectNothingLeft();
  });

  it('shows when the wrapper is not installed', () => {
    resetCoveredAlertsForTests();
    showAlertOverLock('Title');
    expect(native.mock.calls).toEqual([['Title']]);
  });
});

describe('installing', () => {
  it('twice wraps once', () => {
    const wrapped = Alert.alert;
    installCoveredAlerts();
    expect(Alert.alert).toBe(wrapped);
    Alert.alert('Title');
    expect(native).toHaveBeenCalledTimes(1);
  });

  it('does nothing on web', () => {
    resetCoveredAlertsForTests();
    const before = Alert.alert;
    jest.replaceProperty(Platform, 'OS', 'web');
    installCoveredAlerts();
    expect(Alert.alert).toBe(before);
  });

  it('is undone by the test reset', () => {
    expect(Alert.alert).not.toBe(native);
    resetCoveredAlertsForTests();
    expect(Alert.alert).toBe(native);
  });
});
