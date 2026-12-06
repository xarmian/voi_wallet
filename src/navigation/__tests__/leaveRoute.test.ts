/**
 * Leaving a screen: back when there is a screen behind it, otherwise replace
 * it with Home. A link pushes its screen (Keyreg, AppCall, AppInfo) over the
 * root, so normally Main is behind it and leaving goes back. Replacing with
 * Home guards a screen with nothing behind it; navigating to Home from there
 * would push Home and keep the screen under it.
 */

import {
  CommonActions,
  StackActions,
  StackRouter,
  type ParamListBase,
  type StackNavigationState,
} from '@react-navigation/native';

import { leaveRoute } from '../leaveRoute';

type StackState = StackNavigationState<ParamListBase>;

const options = {
  routeNames: ['Main', 'KeyregConfirm'],
  routeParamList: {},
  routeGetIdList: {},
};

/** A root stack holding only KeyregConfirm, with nothing behind it. */
function linkOpenedRoot() {
  const router = StackRouter({});
  const initial = router.getInitialState(options);
  const state = router.getStateForAction(
    initial,
    StackActions.replace('KeyregConfirm', { networkId: 'algorand-mainnet' }),
    options
  ) as StackState;
  expect(state.routes.map((r) => r.name)).toEqual(['KeyregConfirm']);
  return { router, state };
}

it('replacing with Home leaves Home as the only route', () => {
  const { router, state } = linkOpenedRoot();
  const next = router.getStateForAction(
    state,
    StackActions.replace('Main', { screen: 'Home' }),
    options
  ) as StackState;
  expect(next.routes.map((r) => r.name)).toEqual(['Main']);
  expect(next.routes[0].params).toEqual({ screen: 'Home' });
});

it('navigating to Home instead keeps the left screen under it', () => {
  const { router, state } = linkOpenedRoot();
  const next = router.getStateForAction(
    state,
    CommonActions.navigate('Main', { screen: 'Home' }),
    options
  ) as StackState;
  expect(next.routes.map((r) => r.name)).toEqual(['KeyregConfirm', 'Main']);
});

function fakeNavigation(canGoBack: boolean) {
  return {
    canGoBack: jest.fn(() => canGoBack),
    goBack: jest.fn(),
    dispatch: jest.fn(),
  };
}

it('goes back when there is a screen to go back to', () => {
  const navigation = fakeNavigation(true);
  leaveRoute(navigation);
  expect(navigation.goBack).toHaveBeenCalledTimes(1);
  expect(navigation.dispatch).not.toHaveBeenCalled();
});

it('replaces the screen with Home when it is the only route', () => {
  const navigation = fakeNavigation(false);
  leaveRoute(navigation);
  expect(navigation.goBack).not.toHaveBeenCalled();
  expect(navigation.dispatch).toHaveBeenCalledWith(
    StackActions.replace('Main', { screen: 'Home' })
  );
});
