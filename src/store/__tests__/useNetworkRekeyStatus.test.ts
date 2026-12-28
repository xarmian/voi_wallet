import { act, renderHook } from '@testing-library/react-native';
import { AppState, AppStateStatus } from 'react-native';
import { NetworkId } from '@/types/network';
import {
  networkRekeyStatus,
  REKEY_STATUS_TTL,
} from '@/services/wallet/networkRekeyStatus';
import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import { useNetworkRekeyStatus } from '../useNetworkRekeyStatus';
import { useNetworkStore } from '../networkStore';
const mockLookup = jest.fn();
let mockFocused = true;
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => mockFocused,
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (network: string) => ({
      getAccountRekeyInfo: (address: string, skip: boolean) =>
        mockLookup(address, network, skip),
    }),
  },
}));
jest.mock('../networkStore', () => ({
  useNetworkStore: require('zustand/vanilla').createStore(() => ({
    availableNetworks: ['voi-mainnet', 'algorand-mainnet'],
  })),
}));

beforeEach(() => {
  jest.useFakeTimers();
  mockFocused = true;
  useNetworkStore.setState({
    availableNetworks: [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET],
  });
  networkRekeyStatus.invalidate();
  mockLookup
    .mockReset()
    .mockResolvedValue({ isRekeyed: true, authAddress: 'AUTH' });
});
afterEach(() => {
  networkRekeyStatus.invalidate();
  jest.useRealTimers();
});
it('fetches only the requested address after a frame and retains shallow selector identity', async () => {
  const { result, rerender, unmount } = await renderHook(() =>
    useNetworkRekeyStatus('SOURCE')
  );
  expect(mockLookup).not.toHaveBeenCalled();
  expect(result.current.delegatedEverywhere).toBe(false);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20);
  });
  expect(mockLookup).toHaveBeenCalledTimes(2);
  expect(
    mockLookup.mock.calls.every(
      ([address, , skip]) => address === 'SOURCE' && skip === true
    )
  ).toBe(true);
  expect(result.current.delegatedEverywhere).toBe(true);
  const first = result.current;
  await act(() => {
    networkRekeyStatus.store.setState((s) => ({
      entries: {
        ...s.entries,
        OTHER: { value: { status: 'self' }, expires: Date.now() + 10000 },
      },
    }));
  });
  await rerender({});
  expect(result.current).toBe(first);
  await act(() => {
    invalidateRekeyStatus();
  });
  expect(result.current.delegatedEverywhere).toBe(false);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20);
  });
  expect(mockLookup).toHaveBeenCalledTimes(4);
  await act(() => {
    useNetworkStore.setState({
      availableNetworks: [
        ...useNetworkStore.getState().availableNetworks,
        'future-network' as NetworkId,
      ],
    });
  });
  expect(result.current.perNetwork['future-network' as NetworkId]).toEqual({
    status: 'unknown',
  });
  expect(result.current.delegatedEverywhere).toBe(false);
  await unmount();
});
it('cancels scheduled loading on unmount', async () => {
  const { unmount } = await renderHook(() => useNetworkRekeyStatus('OTHER'));
  await unmount();
  await jest.advanceTimersByTimeAsync(20);
  expect(mockLookup).not.toHaveBeenCalled();
});

it('keeps an expired entry whose timer has not fired, but never starts from one', async () => {
  const shown = await renderHook(() => useNetworkRekeyStatus('SOURCE'));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20);
  });
  expect(shown.result.current.delegatedEverywhere).toBe(true);
  // Past the expiry without running timers; only one entry is dropped.
  jest.setSystemTime(Date.now() + REKEY_STATUS_TTL);
  await act(async () => {
    networkRekeyStatus.store.setState((state) => {
      const entries = { ...state.entries };
      delete entries['SOURCE:voi-mainnet'];
      return { entries };
    });
  });
  expect(shown.result.current.delegatedEverywhere).toBe(true);
  const fresh = await renderHook(() => useNetworkRekeyStatus('SOURCE'));
  expect(
    Object.values(fresh.result.current.perNetwork).every(
      (value) => value.status === 'unknown'
    )
  ).toBe(true);
  await fresh.unmount();
  await shown.unmount();
});
it('uses the answer of a re-read that outlasted its own expiry', async () => {
  const { result, unmount } = await renderHook(() =>
    useNetworkRekeyStatus('SOURCE')
  );
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20);
  });
  const finish: ((info: { isRekeyed: boolean }) => void)[] = [];
  mockLookup.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish.push(resolve);
      })
  );
  await act(async () => {
    await jest.advanceTimersByTimeAsync(REKEY_STATUS_TTL);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(20);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(REKEY_STATUS_TTL + 1000);
  });
  expect(finish).toHaveLength(2);
  expect(result.current.delegatedEverywhere).toBe(true);
  await act(async () => finish.forEach((done) => done({ isRekeyed: false })));
  expect(
    Object.values(result.current.perNetwork).map((value) => value.status)
  ).toEqual(['self', 'self']);
  expect(result.current.delegatedEverywhere).toBe(false);
  await unmount();
});

it('reads only while its screen is in view', async () => {
  let changeState: (state: AppStateStatus) => void = () => {};
  const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    event: string,
    listener: typeof changeState
  ) => {
    if (event === 'change') changeState = listener;
    return { remove: jest.fn() };
  }) as typeof AppState.addEventListener);
  const { result, rerender, unmount } = await renderHook(() =>
    useNetworkRekeyStatus('SOURCE')
  );
  const pass = (ms: number) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  // One act per expiry, so a re-read it schedules would run.
  const passTwoExpiries = async () => {
    await pass(REKEY_STATUS_TTL + 20);
    await pass(REKEY_STATUS_TTL + 20);
  };
  const networksRead = () => mockLookup.mock.calls.map(([, id]) => id).sort();
  const both = [NetworkId.ALGORAND_MAINNET, NetworkId.VOI_MAINNET];
  await pass(20);
  expect(networksRead()).toEqual(both);

  mockLookup.mockClear();
  mockFocused = false;
  await rerender({});
  await passTwoExpiries();
  expect(mockLookup).not.toHaveBeenCalled();
  expect(result.current.delegatedEverywhere).toBe(true);
  mockFocused = true;
  await rerender({});
  await pass(20);
  expect(networksRead()).toEqual(both);

  mockLookup.mockClear();
  await act(() => changeState('background'));
  await passTwoExpiries();
  expect(mockLookup).not.toHaveBeenCalled();
  expect(result.current.delegatedEverywhere).toBe(true);
  await act(() => changeState('active'));
  await pass(20);
  expect(networksRead()).toEqual(both);
  await unmount();
  listen.mockRestore();
});
