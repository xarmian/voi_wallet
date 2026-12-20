import { act, renderHook } from '@testing-library/react-native';
import { AppState, AppStateStatus } from 'react-native';
import {
  HOME_BALANCE_POLL_MS,
  useHomeBalanceAutoRefresh,
} from '../useHomeBalanceAutoRefresh';

let mockFocused = true;
const mockSkip = jest.fn();
const mockLoadBalance = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => mockFocused,
}));
jest.mock('@/services/network/offline', () => ({
  shouldSkipForOffline: (scope: string) => mockSkip(scope),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ loadAccountBalance: mockLoadBalance }),
  },
}));

const remove = jest.fn();
const initialState = AppState.currentState;
let onChange: (state: AppStateStatus) => void;

beforeEach(() => {
  jest.useFakeTimers();
  mockFocused = true;
  mockSkip.mockReturnValue(false);
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    event: string,
    listener: typeof onChange
  ) => {
    if (event === 'change') onChange = listener;
    return { remove };
  }) as typeof AppState.addEventListener);
});

afterEach(() => {
  AppState.currentState = initialState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const changeState = (state: AppStateStatus) =>
  act(() => {
    AppState.currentState = state;
    onChange(state);
  });

it('checks freshness on mount and forces a refresh every 30 seconds', async () => {
  expect(HOME_BALANCE_POLL_MS).toBe(30_000);
  await renderHook(() => useHomeBalanceAutoRefresh('A', true));
  expect(mockLoadBalance.mock.calls).toEqual([['A']]);
  jest.advanceTimersByTime(29_999);
  expect(mockLoadBalance).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1);
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['A', true]]);
  jest.advanceTimersByTime(30_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['A', true], ['A', true]]);
});

it('stops on blur and starts a new polling cycle on refocus', async () => {
  const view = await renderHook(() => useHomeBalanceAutoRefresh('A', true));
  mockFocused = false;
  await view.rerender({});
  jest.advanceTimersByTime(60_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A']]);
  mockFocused = true;
  await view.rerender({});
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['A']]);
  jest.advanceTimersByTime(30_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['A'], ['A', true]]);
});

it('pauses in the background and checks freshness on return', async () => {
  await renderHook(() => useHomeBalanceAutoRefresh('A', true));
  await changeState('background');
  jest.advanceTimersByTime(60_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A']]);
  await changeState('active');
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['A']]);
  jest.advanceTimersByTime(30_000);
  expect(mockLoadBalance).toHaveBeenLastCalledWith('A', true);
});

it('never refreshes in signer mode', async () => {
  await renderHook(() => useHomeBalanceAutoRefresh('A', false));
  jest.advanceTimersByTime(60_000);
  await changeState('background');
  await changeState('active');
  jest.advanceTimersByTime(60_000);
  expect(mockLoadBalance).not.toHaveBeenCalled();
});

it('waits for a nonempty account ID and stops when disabled', async () => {
  let id: string | undefined;
  let enabled = true;
  const view = await renderHook(() => useHomeBalanceAutoRefresh(id, enabled));
  id = '';
  await view.rerender({});
  jest.advanceTimersByTime(30_000);
  expect(mockLoadBalance).not.toHaveBeenCalled();
  id = 'A';
  await view.rerender({});
  enabled = false;
  await view.rerender({});
  jest.advanceTimersByTime(60_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A']]);
});

it('skips offline calls and retries on the next tick after reconnecting', async () => {
  mockSkip.mockReturnValue(true);
  await renderHook(() => useHomeBalanceAutoRefresh('A', true));
  jest.advanceTimersByTime(30_000);
  expect(mockSkip.mock.calls).toEqual([['home-refresh'], ['home-refresh']]);
  expect(mockLoadBalance).not.toHaveBeenCalled();
  mockSkip.mockReturnValue(false);
  jest.advanceTimersByTime(30_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A', true]]);
});

it('cancels the previous account timer when switching accounts', async () => {
  let id = 'A';
  const view = await renderHook(() => useHomeBalanceAutoRefresh(id, true));
  jest.advanceTimersByTime(15_000);
  id = 'B';
  await view.rerender({});
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['B']]);
  jest.advanceTimersByTime(30_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['B'], ['B', true]]);
});

it('clears the interval and removes the AppState subscription on unmount', async () => {
  const start = jest.spyOn(global, 'setInterval');
  const clear = jest.spyOn(global, 'clearInterval');
  const view = await renderHook(() => useHomeBalanceAutoRefresh('A', true));
  const interval = start.mock.results[0].value;
  await view.unmount();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(clear).toHaveBeenCalledWith(interval);
  jest.advanceTimersByTime(60_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A']]);
});

it('polls when the launch app state is not yet known', async () => {
  AppState.currentState = 'unknown' as AppStateStatus;
  await renderHook(() => useHomeBalanceAutoRefresh('A', true));
  expect(mockLoadBalance.mock.calls).toEqual([['A']]);
  jest.advanceTimersByTime(30_000);
  expect(mockLoadBalance.mock.calls).toEqual([['A'], ['A', true]]);
});
