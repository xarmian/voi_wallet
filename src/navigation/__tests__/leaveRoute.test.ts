/**
 * Leaving a screen: back when there is a screen behind it, otherwise replace
 * it with Home. A link pushes its screen (Keyreg, AppCall, AppInfo) over the
 * root, so normally Main is behind it and leaving goes back. Replacing with
 * Home guards a screen with nothing behind it; navigating to Home from there
 * would push Home and keep the screen under it.
 */

import { StackActions } from '@react-navigation/native';

import { leaveRoute } from '../leaveRoute';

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
