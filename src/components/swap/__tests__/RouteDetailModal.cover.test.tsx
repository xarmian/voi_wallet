import React from 'react';
import { Animated } from 'react-native';
import { act, render } from '@testing-library/react-native';
import type {
  SwapToken,
  UnifiedRoute,
  UnifiedRoutePool,
} from '@/services/swap/types';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: (selector: (s: unknown) => unknown) =>
    selector({ currentNetwork: 'voi-mainnet' }),
}));

import { RouteDetailModal } from '../RouteDetailModal';

const cover = (next: boolean) => act(async () => setCovered(next));

const TOKEN_IN = { id: 1, symbol: 'AAA', name: 'A', decimals: 6 } as SwapToken;
const TOKEN_OUT = { id: 2, symbol: 'BBB', name: 'B', decimals: 6 } as SwapToken;

/** A route that counts how often its pools are turned into steps. */
function countedRoute(poolId: string) {
  const pools: UnifiedRoutePool[] = [
    { poolId, dex: 'humble', inputAmount: '1000000', outputAmount: '2000000' },
  ];
  const load = jest.spyOn(pools, 'map');
  const route: UnifiedRoute = { type: 'direct', pools, totalPools: 1 };
  return { route, load };
}

const onClose = jest.fn();
const modal = (route: UnifiedRoute, visible = true) => (
  <RouteDetailModal
    visible={visible}
    route={route}
    inputToken={TOKEN_IN}
    outputToken={TOKEN_OUT}
    onClose={onClose}
  />
);

let spring: jest.SpyInstance;
let timing: jest.SpyInstance;
beforeEach(() => {
  resetCoverForTests();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  spring = jest.spyOn(Animated, 'spring');
  timing = jest.spyOn(Animated, 'timing');
});
afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

it('neither reloads nor clears the steps across a lock', async () => {
  const { route, load } = countedRoute('pool-1');
  const view = await render(modal(route));
  expect(view.getByText('pool-1')).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);

  await cover(true);
  expect(view.queryByText('pool-1')).toBeNull();
  expect(load).toHaveBeenCalledTimes(1);

  await cover(false);
  expect(view.getByText('pool-1')).toBeTruthy();
  expect(view.queryByText('Loading route details...')).toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

it('loads again for a new route and after a close', async () => {
  const first = countedRoute('pool-1');
  const second = countedRoute('pool-2');
  const view = await render(modal(first.route));
  await view.rerender(modal(second.route));
  expect(view.getByText('pool-2')).toBeTruthy();
  expect(second.load).toHaveBeenCalledTimes(1);

  await view.rerender(modal(second.route, false));
  await view.rerender(modal(second.route));
  expect(view.getByText('pool-2')).toBeTruthy();
  expect(second.load).toHaveBeenCalledTimes(2);
});

it('plays the entrance again after unlock', async () => {
  await render(modal(countedRoute('pool-1').route));
  expect(spring).toHaveBeenCalledTimes(1);

  await cover(true);
  expect(spring).toHaveBeenCalledTimes(1);
  expect(timing).toHaveBeenCalledWith(
    spring.mock.calls[0][0],
    expect.objectContaining({ toValue: 0 })
  );

  await cover(false);
  expect(spring).toHaveBeenCalledTimes(2);
  expect(spring).toHaveBeenLastCalledWith(
    spring.mock.calls[0][0],
    expect.objectContaining({ toValue: 1 })
  );
});
