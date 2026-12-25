import { AppState, type AppStateStatus } from 'react-native';
import { beginHold, holdReleased } from '../holdRelease';

const ends: (() => void)[] = [];
const begin = () => {
  const end = beginHold();
  ends.push(end);
  return end;
};
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const watch = (maxMs?: number) => {
  const resolved = jest.fn();
  void holdReleased(maxMs).then(resolved);
  return resolved;
};

let appStateListeners: Set<(state: AppStateStatus) => void>;
const appState = (state: AppStateStatus) =>
  [...appStateListeners].forEach((listener) => listener(state));

beforeEach(() => {
  jest.useFakeTimers();
  appStateListeners = new Set();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _: string,
    listener: (state: AppStateStatus) => void
  ) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  }) as never);
});
afterEach(() => {
  jest.restoreAllMocks();
  ends.splice(0).forEach((end) => end());
  jest.useRealTimers();
});

it('resolves at once, with no timer, when no touch is registered', async () => {
  const resolved = watch();
  expect(jest.getTimerCount()).toBe(0);
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('waits for the touch to end and leaves no timer', async () => {
  const end = begin();
  const resolved = watch();
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(1);
  end();
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('waits for the last of two touches', async () => {
  const first = begin();
  const second = begin();
  const resolved = watch();
  first();
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  second();
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('ending one touch twice does not end another', async () => {
  const first = begin();
  const second = begin();
  first();
  first();
  const resolved = watch();
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  second();
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('stops waiting after 5 s and leaves no timer', async () => {
  begin();
  const resolved = watch();
  jest.advanceTimersByTime(4999);
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('takes another limit', async () => {
  begin();
  const resolved = watch(100);
  jest.advanceTimersByTime(99);
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('releases everyone who waits when the touch ends', async () => {
  const end = begin();
  const one = watch();
  const two = watch();
  await flush();
  expect(one).not.toHaveBeenCalled();
  expect(two).not.toHaveBeenCalled();
  end();
  await flush();
  expect(one).toHaveBeenCalledTimes(1);
  expect(two).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

// Android runs no timer in the background, so the limit does not help there.
it('stops waiting when the app goes to the background', async () => {
  begin();
  const resolved = watch();
  appState('inactive');
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  appState('background');
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
  expect(appStateListeners.size).toBe(0);
});

it('does not wait while the app is in the background', async () => {
  begin();
  // jest.replaceProperty refuses it: the mock's currentState is a function.
  const { currentState } = AppState;
  AppState.currentState = 'background';
  try {
    const resolved = watch();
    await flush();
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    AppState.currentState = currentState;
  }
});

it('listens to the app only while it waits', async () => {
  const end = begin();
  const resolved = watch();
  expect(appStateListeners.size).toBe(1);
  end();
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(appStateListeners.size).toBe(0);
});

it('forgets a touch whose end was lost, so that the next wait is short', async () => {
  const lost = begin();
  watch();
  jest.advanceTimersByTime(5000);
  const next = watch();
  await flush();
  expect(next).toHaveBeenCalledTimes(1);
  begin();
  const later = watch();
  lost();
  await flush();
  expect(later).not.toHaveBeenCalled();
});
