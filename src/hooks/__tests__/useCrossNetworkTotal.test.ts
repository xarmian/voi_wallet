/**
 * The optional "All networks" total on Home: the account's fiat value summed
 * over the mainnets that have pricing. Off by default, and nothing is fetched
 * while it is off. One network failing gives a partial total that names it.
 * Unpriced balances retry while focused. Other results last 60 seconds,
 * and pull-to-refresh reads every network again. A wipe forgets them.
 */
// Home is focused while mounted; focus() runs the focus effects again, as
// coming back to Home does.
let mockFocusEffects: (() => unknown)[] = [];
jest.mock('@react-navigation/native', () => {
  const { useEffect } = require('react');
  return {
    useFocusEffect: (effect: () => unknown) => {
      useEffect(() => {
        mockFocusEffects.push(effect);
        const cleanup = effect();
        return () => {
          mockFocusEffects = mockFocusEffects.filter((e) => e !== effect);
          if (typeof cleanup === 'function') cleanup();
        };
      }, [effect]);
    },
  };
});
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockGetAccountBalance: Record<string, jest.Mock> = {};
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (id: string) => ({
      getAccountBalance: (address: string) => {
        const fetch = mockGetAccountBalance[id];
        if (!fetch) throw new Error(`unexpected network ${id}`);
        return fetch(address);
      },
    }),
  },
}));

import { useLayoutEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import {
  CROSS_NETWORK_UNPRICED_RETRY_MS,
  refreshCrossNetworkTotal,
  useCrossNetworkTotal,
} from '../useCrossNetworkTotal';
import {
  __relaunchCrossNetworkTotalForTests,
  forgetCrossNetworkTotals,
  loadKeptTotals,
} from '@/services/crossNetworkTotal';
import { fiatValueOfBalance } from '@/utils/fiatValue';
import { useCrossNetworkTotalStore } from '@/store/crossNetworkTotalStore';
import { useExperimentalStore } from '@/store/experimentalStore';
import { runWipeResets } from '@/services/wipe/gate';
import { NetworkId } from '@/types/network';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const TESTNET = 'algorand-testnet';

// 10 VOI at $0.5 and 4 ALGO at $0.25 (6 decimals each).
const voiBalance = {
  address: 'ADDR',
  amount: 10_000_000n,
  minBalance: 0,
  assets: [],
  nativePrice: 0.5,
};
const algoBalance = {
  address: 'ADDR',
  amount: 4_000_000,
  minBalance: 0,
  assets: [],
  nativePrice: 0.25,
};

let now = 1_000_000;

beforeEach(async () => {
  await AsyncStorage.clear();
  runWipeResets();
  mockGetAccountBalance[VOI] = jest.fn(async () => voiBalance);
  mockGetAccountBalance[ALGO] = jest.fn(async () => algoBalance);
  mockGetAccountBalance[TESTNET] = jest.fn(async () => algoBalance);
  useCrossNetworkTotalStore.setState({ enabled: true });
  useExperimentalStore.setState({ showTestNetworks: false });
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const calls = (id: string) => mockGetAccountBalance[id].mock.calls.length;
const focus = () =>
  act(async () => {
    mockFocusEffects.forEach((effect) => effect());
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

it('is off by default', () => {
  expect(useCrossNetworkTotalStore.getInitialState().enabled).toBe(false);
});

it('fetches nothing while it is off', async () => {
  useCrossNetworkTotalStore.setState({ enabled: false });
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls(VOI)).toBe(0);
  expect(calls(ALGO)).toBe(0);
  expect(result.current.total).toBeNull();
  expect(result.current.pending).toBe(false);
});

it('sums every mainnet with pricing', async () => {
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(result.current.total).toBe(6));
  expect(result.current.unavailable).toEqual([]);
  expect(mockGetAccountBalance[VOI]).toHaveBeenCalledWith('ADDR');
  expect(mockGetAccountBalance[ALGO]).toHaveBeenCalledWith('ADDR');
});

it('one network failing gives a partial total that names it', async () => {
  mockGetAccountBalance[ALGO].mockRejectedValue(new Error('node down'));
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(result.current.unavailable).toEqual(['Algorand']));
  expect(result.current.total).toBe(5);
  expect(result.current.pending).toBe(false);
});

it('withholds the sum and retries only the unpriced network while focused', async () => {
  jest.useFakeTimers({ now });
  mockGetAccountBalance[ALGO].mockResolvedValueOnce({
    ...algoBalance,
    nativePrice: undefined,
  });
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  expect(result.current).toEqual({
    total: null,
    pending: true,
    unavailable: [],
  });
  expect(CROSS_NETWORK_UNPRICED_RETRY_MS).toBe(10_000);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(CROSS_NETWORK_UNPRICED_RETRY_MS - 1);
  });
  expect(calls(ALGO)).toBe(1);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(result.current).toEqual({ total: 6, pending: false, unavailable: [] });
  expect(calls(ALGO)).toBe(2);
  expect(calls(VOI)).toBe(1);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(70_000);
  });
  expect(calls(ALGO)).toBe(2);
});

it('uses the active balance immediately and tracks updates without reading its network', async () => {
  let balance = algoBalance;
  const { result, rerender } = await renderHook(() =>
    useCrossNetworkTotal('ADDR', { networkId: ALGO, balance })
  );
  expect(result.current.total).toBe(6);
  balance = { ...algoBalance, nativePrice: 2 };
  await rerender(undefined);
  expect(result.current.total).toBe(13);
  expect(calls(ALGO)).toBe(0);
  expect(calls(VOI)).toBe(1);
});

it('ignores an active balance for another address', async () => {
  const balance = { ...algoBalance, address: 'OTHER', nativePrice: 2 };
  const { result } = await renderHook(() =>
    useCrossNetworkTotal('ADDR', { networkId: ALGO, balance })
  );
  expect(result.current.total).toBe(6);
  expect(calls(ALGO)).toBe(1);
});

it('turns pending when the active balance loses its price, then retries it', async () => {
  jest.useFakeTimers({ now });
  let balance = { ...algoBalance, nativePrice: 2 as number | undefined };
  const { result, rerender } = await renderHook(() =>
    useCrossNetworkTotal('ADDR', { networkId: ALGO, balance })
  );
  expect(result.current.total).toBe(13);
  expect(calls(ALGO)).toBe(0);
  // The next store balance arrives without a price: not the old 13.
  balance = { ...algoBalance, nativePrice: undefined };
  await rerender(undefined);
  expect(result.current).toEqual({
    total: null,
    pending: true,
    unavailable: [],
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(CROSS_NETWORK_UNPRICED_RETRY_MS);
  });
  expect(calls(ALGO)).toBe(1);
  expect(result.current).toEqual({ total: 6, pending: false, unavailable: [] });
});

it('clears a fed balance on wipe without replaying it', async () => {
  const first = await renderHook(() =>
    useCrossNetworkTotal('ADDR', { networkId: ALGO, balance: algoBalance })
  );
  expect(first.result.current.total).toBe(6);
  expect(calls(ALGO)).toBe(0);
  await act(async () => {
    runWipeResets();
  });
  expect(first.result.current.pending).toBe(true);
  await first.unmount();
  const second = await renderHook(() => useCrossNetworkTotal('ADDR'));
  expect(second.result.current.total).toBe(6);
  expect(calls(ALGO)).toBe(1);
});

it('ignores a feed rendered before a wipe but committed afterward', async () => {
  const balance = { ...algoBalance, nativePrice: 2 };
  const { result } = await renderHook(() => {
    useLayoutEffect(() => {
      runWipeResets();
    }, []);
    return useCrossNetworkTotal('ADDR', { networkId: ALGO, balance });
  });
  expect(result.current.total).toBe(6);
  expect(calls(ALGO)).toBe(1);
});

it('keeps a new active price when an earlier unpriced read finishes', async () => {
  let release!: () => void;
  mockGetAccountBalance[ALGO].mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ ...algoBalance, nativePrice: undefined });
      })
  );
  let balance: typeof algoBalance | undefined;
  const { result, rerender } = await renderHook(() =>
    useCrossNetworkTotal('ADDR', { networkId: ALGO, balance })
  );
  expect(result.current.pending).toBe(true);
  expect(result.current.total).toBeNull();
  balance = algoBalance;
  await rerender(undefined);
  expect(result.current.total).toBe(6);
  await act(async () => release());
  expect(result.current.total).toBe(6);
  expect(calls(ALGO)).toBe(1);
});

it('never fetches a test network, even when test networks are shown', async () => {
  useExperimentalStore.setState({ showTestNetworks: true });
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(result.current.total).toBe(6));
  expect(calls(TESTNET)).toBe(0);
});

it('keeps a result for 60 s', async () => {
  const first = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(first.result.current.total).toBe(6));
  await first.unmount();
  now += 59_000;
  const second = await renderHook(() => useCrossNetworkTotal('ADDR'));
  expect(second.result.current.total).toBe(6);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls(VOI)).toBe(1);
  expect(calls(ALGO)).toBe(1);
  await second.unmount();
  now += 2_000;
  const third = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(calls(VOI)).toBe(2));
  expect(calls(ALGO)).toBe(2);
  await waitFor(() => expect(third.result.current.total).toBe(6));
});

it('reads again on focus what is older than 60 s, without a remount', async () => {
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(result.current.total).toBe(6));
  now += 59_000;
  await focus();
  expect(calls(VOI)).toBe(1);
  expect(calls(ALGO)).toBe(1);
  // Past the 60 s, the next focus reads both networks again.
  mockGetAccountBalance[VOI].mockResolvedValue({
    ...voiBalance,
    amount: 20_000_000n,
  });
  now += 2_000;
  await focus();
  expect(calls(VOI)).toBe(2);
  expect(calls(ALGO)).toBe(2);
  await waitFor(() => expect(result.current.total).toBe(11));
});

it('retries a failed network on focus once its 60 s have passed', async () => {
  mockGetAccountBalance[ALGO].mockRejectedValueOnce(new Error('node down'));
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(result.current.unavailable).toEqual(['Algorand']));
  now += 61_000;
  await focus();
  await waitFor(() => expect(result.current.unavailable).toEqual([]));
  expect(result.current.total).toBe(6);
});

it('pull-to-refresh reads every network again within the 60 s, and retries a failed one', async () => {
  mockGetAccountBalance[ALGO].mockRejectedValueOnce(new Error('node down'));
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(result.current.unavailable).toEqual(['Algorand']));
  expect(result.current.total).toBe(5);
  now += 1_000;
  await act(async () => {
    await refreshCrossNetworkTotal('ADDR');
  });
  expect(calls(VOI)).toBe(2);
  expect(calls(ALGO)).toBe(2);
  expect(result.current.unavailable).toEqual([]);
  expect(result.current.total).toBe(6);
});

it('pull-to-refresh reads nothing while the total is off', async () => {
  useCrossNetworkTotalStore.setState({ enabled: false });
  await act(async () => {
    await refreshCrossNetworkTotal('ADDR');
  });
  expect(calls(VOI)).toBe(0);
  expect(calls(ALGO)).toBe(0);
});

it('a wipe forgets the kept results', async () => {
  const first = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(first.result.current.total).toBe(6));
  await act(async () => {
    runWipeResets();
  });
  expect(first.result.current.total).toBeNull();
  await first.unmount();
  const second = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(calls(VOI)).toBe(2));
  await waitFor(() => expect(second.result.current.total).toBe(6));
});

it('a load begun before a wipe keeps nothing', async () => {
  let release!: () => void;
  mockGetAccountBalance[VOI].mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(voiBalance);
      })
  );
  const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
  await waitFor(() => expect(calls(VOI)).toBe(1));
  await act(async () => {
    runWipeResets();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(result.current.total).toBeNull();
});

describe('kept between launches', () => {
  const KEY = '@voi_wallet_cross_network_totals';
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
    });
  const stored = async () =>
    Object.fromEntries(
      (
        JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]') as [
          string,
          number,
          boolean?,
        ][]
      ).map(([key, ...rest]) => [key, rest])
    );
  /** What the last session kept: 100 on Voi, 40 on Algorand. */
  const lastSession = async (
    entries: unknown = [
      [`${VOI}|ADDR`, 100],
      [`${ALGO}|ADDR`, 40],
    ]
  ) => {
    await AsyncStorage.setItem(KEY, JSON.stringify(entries));
    __relaunchCrossNetworkTotalForTests();
  };
  const hold = (id: string) => {
    let release!: (balance: unknown) => void;
    mockGetAccountBalance[id].mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve))
    );
    return (balance: unknown) => act(async () => release(balance));
  };

  it('shows the last total on open while the reads run, then each result', async () => {
    await lastSession();
    const finishVoi = hold(VOI);
    const finishAlgo = hold(ALGO);
    const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    expect(result.current).toEqual({
      total: 140,
      pending: false,
      unavailable: [],
    });
    // Due for a refresh although the clock says nothing about its age.
    expect(calls(VOI)).toBe(1);
    expect(calls(ALGO)).toBe(1);

    await finishVoi(voiBalance);
    expect(result.current.total).toBe(45);
    await finishAlgo(algoBalance);
    expect(result.current.total).toBe(6);
    await settle();
    expect(await stored()).toEqual({
      [`${VOI}|ADDR`]: [5],
      [`${ALGO}|ADDR`]: [1],
    });
  });

  it('reads again on focus what was only read from storage', async () => {
    await lastSession();
    mockGetAccountBalance[ALGO].mockReturnValue(new Promise(() => {}));
    useCrossNetworkTotalStore.setState({ enabled: false });
    await renderHook(() => useCrossNetworkTotal('ADDR'));
    await act(async () => {
      await loadKeptTotals();
    });
    now = 10; // even a clock that has gone back leaves it due
    await act(async () =>
      useCrossNetworkTotalStore.setState({ enabled: true })
    );
    expect(calls(VOI)).toBe(1);
    expect(calls(ALGO)).toBe(1);
  });

  it('ignores malformed entries', async () => {
    await lastSession([
      [`${VOI}|ADDR`, 100],
      [`${ALGO}|ADDR`, 'x'],
      [`${ALGO}|ADDR`, null],
      [7, 7],
      null,
    ]);
    mockGetAccountBalance[VOI].mockReturnValue(new Promise(() => {}));
    const finishAlgo = hold(ALGO);
    const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    expect(result.current.pending).toBe(true);
    await finishAlgo(algoBalance);
    expect(result.current.total).toBe(101);
  });

  it('a background read without a price keeps the number and is retried soon', async () => {
    jest.useFakeTimers({ now });
    await lastSession();
    mockGetAccountBalance[ALGO].mockResolvedValueOnce({
      ...algoBalance,
      nativePrice: undefined,
    });
    const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    expect(result.current).toEqual({
      total: 45,
      pending: false,
      unavailable: [],
    });
    expect((await stored())[`${ALGO}|ADDR`]).toEqual([40]);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(CROSS_NETWORK_UNPRICED_RETRY_MS);
    });
    expect(calls(ALGO)).toBe(2);
    expect(result.current.total).toBe(6);
  });

  it('a failed read still names the network, and the next launch has the number', async () => {
    await lastSession();
    mockGetAccountBalance[ALGO].mockRejectedValue(new Error('node down'));
    const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    expect(result.current).toEqual({
      total: 5,
      pending: false,
      unavailable: ['Algorand'],
    });
    expect((await stored())[`${ALGO}|ADDR`]).toEqual([40]);
  });

  it('a balance still loading does not replace the last number; its result does', async () => {
    await lastSession();
    mockGetAccountBalance[VOI].mockReturnValue(new Promise(() => {}));
    mockGetAccountBalance[ALGO].mockReturnValue(new Promise(() => {}));
    let active: Parameters<typeof useCrossNetworkTotal>[1];
    const { result, rerender } = await renderHook(() =>
      useCrossNetworkTotal('ADDR', active)
    );
    await settle();
    active = {
      networkId: ALGO,
      balance: { ...algoBalance, unresolvedAssets: 4 },
      partial: true,
    };
    await rerender(undefined);
    await settle();
    expect(result.current.total).toBe(140);
    expect((await stored())[`${ALGO}|ADDR`]).toEqual([40]);

    active = {
      networkId: ALGO,
      balance: { ...algoBalance, unresolvedAssets: 1 },
    };
    await rerender(undefined);
    await settle();
    expect(result.current).toEqual({
      total: 101,
      pending: false,
      unavailable: [],
      incomplete: true,
    });
    expect((await stored())[`${ALGO}|ADDR`]).toEqual([1, true]);
  });

  it('with nothing kept, a balance still loading counts as incomplete and is not kept', async () => {
    const balance = { ...algoBalance, unresolvedAssets: 4 };
    const { result } = await renderHook(() =>
      useCrossNetworkTotal('ADDR', { networkId: ALGO, balance, partial: true })
    );
    await settle();
    expect(result.current).toMatchObject({ total: 6, incomplete: true });
    expect(await stored()).toEqual({ [`${VOI}|ADDR`]: [5] });
  });

  it('marks a network read with assets left out, until a read has them all', async () => {
    mockGetAccountBalance[ALGO].mockResolvedValueOnce({
      ...algoBalance,
      unresolvedAssets: 2,
    });
    const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    expect(result.current).toMatchObject({ total: 6, incomplete: true });
    await act(async () => {
      await refreshCrossNetworkTotal('ADDR');
    });
    expect(result.current).toEqual({
      total: 6,
      pending: false,
      unavailable: [],
    });
  });

  it('marks a network read without its tokens, and the active balance too', async () => {
    mockGetAccountBalance[ALGO].mockResolvedValueOnce({
      ...algoBalance,
      tokensUnavailable: true,
    });
    const read = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    expect(read.result.current.incomplete).toBe(true);
    await act(async () => {
      await refreshCrossNetworkTotal('ADDR');
    });
    expect(read.result.current.incomplete).toBeFalsy();

    const balance = { ...algoBalance, tokensUnavailable: true };
    const active = await renderHook(() =>
      useCrossNetworkTotal('ADDR', { networkId: ALGO, balance })
    );
    await settle();
    expect(active.result.current.incomplete).toBe(true);
  });

  it('stays pending while Home has no price for the active balance', async () => {
    await lastSession();
    const balance = { ...algoBalance, nativePrice: undefined };
    mockGetAccountBalance[VOI].mockReturnValue(new Promise(() => {}));
    const { result } = await renderHook(() =>
      useCrossNetworkTotal('ADDR', { networkId: ALGO, balance })
    );
    await settle();
    expect(result.current.pending).toBe(true);
    expect(result.current.total).toBeNull();
    expect((await stored())[`${ALGO}|ADDR`]).toEqual([40]);
  });

  it('a wipe drops the numbers, and a read from before it writes nothing', async () => {
    await lastSession();
    const finishAlgo = hold(ALGO);
    const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    expect(result.current.total).toBe(45);
    await AsyncStorage.clear();
    jest.mocked(AsyncStorage.setItem).mockClear();
    await act(async () => {
      runWipeResets();
    });
    expect(result.current.total).toBeNull();
    await finishAlgo(algoBalance);
    await settle();
    expect(result.current.total).toBeNull();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('forgets a removed address in memory and storage, a read in flight included', async () => {
    await lastSession([
      [`${VOI}|ADDR`, 100],
      [`${ALGO}|ADDR`, 40],
      [`${VOI}|OTHER`, 7],
    ]);
    const finishAlgo = hold(ALGO);
    const { result } = await renderHook(() => useCrossNetworkTotal('ADDR'));
    await settle();
    await act(async () => {
      await forgetCrossNetworkTotals('ADDR');
    });
    expect(result.current.total).toBeNull();
    await finishAlgo(algoBalance);
    await settle();
    expect(result.current.total).toBeNull();
    expect(await stored()).toEqual({ [`${VOI}|OTHER`]: [7] });

    // The same address added again is read again.
    await act(async () => {
      await refreshCrossNetworkTotal('ADDR');
    });
    expect(result.current.total).toBe(6);
  });
});

describe('fiatValueOfBalance', () => {
  const cfg = {
    nativeDecimals: 6,
    capabilities: { pricing: { provider: 'vestige' as const, apiUrl: '' } },
  };

  it('converts BigInt amounts explicitly, above 2^53 too', () => {
    const big = 2n ** 60n;
    expect(
      fiatValueOfBalance({ amount: big, nativePrice: 1, assets: [] }, cfg)
    ).toBe(Number(big) / 1e6);
    expect(() =>
      fiatValueOfBalance(
        {
          amount: big,
          nativePrice: 2,
          assets: [
            { assetId: 1, amount: big, decimals: 2, usdValue: '0.5' },
            { assetId: 2, amount: 7n, decimals: 0 },
          ],
        },
        cfg
      )
    ).not.toThrow();
  });

  it('uses the network decimals and each asset unit price', () => {
    expect(
      fiatValueOfBalance(
        {
          amount: 1_000n,
          nativePrice: 3,
          assets: [
            { assetId: 1, amount: 250n, decimals: 2, usdValue: '4' },
            { assetId: 2, amount: 9, decimals: 0 },
          ],
        },
        { ...cfg, nativeDecimals: 3 }
      )
    ).toBe(3 + 10);
  });

  it('a positive unpriced native balance has an unknown value', () => {
    expect(fiatValueOfBalance({ amount: 5n, assets: [] }, cfg)).toBeNull();
  });
});
