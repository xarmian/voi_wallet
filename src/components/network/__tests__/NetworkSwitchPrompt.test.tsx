jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * A screen opened for a network that isn't active shows one prompt in place
 * of its content: switch (through ensureActiveNetwork) or go back. The
 * content renders only once the switch has finished. A network the person
 * can't use offers the way back only.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import { StackActions } from '@react-navigation/native';
import { useNetworkStore } from '@/store/networkStore';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

const mockEnsureActiveNetwork = jest.fn();
jest.mock('@/services/network/ensureActiveNetwork', () => ({
  ...jest.requireActual('@/services/network/ensureActiveNetwork'),
  ensureActiveNetwork: (id: string) => mockEnsureActiveNetwork(id),
}));
let mockAvailable: (id: string) => boolean = () => true;
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  isNetworkAvailable: (id: string) => mockAvailable(id),
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
const mockNavigation = {
  canGoBack: jest.fn(() => true),
  goBack: jest.fn(),
  navigate: jest.fn(),
  dispatch: jest.fn(),
};
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNavigation,
}));

import { RouteNetworkGate } from '../NetworkSwitchPrompt';

const PROMPT = 'This request is for Algorand; you are on Voi Network.';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const onCancel = jest.fn();
const screen = (networkId?: string) => (
  <RouteNetworkGate
    networkId={networkId}
    title="Send"
    cancelLabel="Cancel"
    onCancel={onCancel}
  >
    <Text>the form</Text>
  </RouteNetworkGate>
);

beforeEach(() => {
  useNetworkStore.setState({ currentNetwork: VOI });
  mockAvailable = () => true;
  onCancel.mockReset();
  mockNavigation.canGoBack.mockReset().mockReturnValue(true);
  mockNavigation.goBack.mockReset();
  mockNavigation.navigate.mockReset();
  mockNavigation.dispatch.mockReset();
  mockEnsureActiveNetwork.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('renders the content when the route names no network', async () => {
  const view = await render(screen());
  expect(view.getByText('the form')).toBeTruthy();
  expect(view.queryByText(PROMPT)).toBeNull();
});

it('renders the content when the route names the active network', async () => {
  const view = await render(screen(VOI));
  expect(view.getByText('the form')).toBeTruthy();
  expect(view.queryByText('Switch')).toBeNull();
});

it('shows the prompt instead of the content for another network', async () => {
  const view = await render(screen(ALGO));
  expect(view.getByText(PROMPT)).toBeTruthy();
  expect(view.getByText('Switch')).toBeTruthy();
  expect(view.getByText('Cancel')).toBeTruthy();
  expect(view.queryByText('the form')).toBeNull();
});

it('Switch renders the content only once ensureActiveNetwork has finished', async () => {
  const switching = deferred();
  mockEnsureActiveNetwork.mockImplementation(async (id: string) => {
    await switching.promise;
    useNetworkStore.setState({ currentNetwork: id });
  });
  const view = await render(screen(ALGO));
  await act(async () => {
    fireEvent.press(view.getByText('Switch'));
  });
  expect(mockEnsureActiveNetwork).toHaveBeenCalledWith(ALGO);
  expect(view.queryByText('the form')).toBeNull();
  await act(async () => {
    switching.resolve();
  });
  expect(view.getByText('the form')).toBeTruthy();
  expect(view.queryByText(PROMPT)).toBeNull();
  expect(onCancel).not.toHaveBeenCalled();
});

it('a failed switch keeps the prompt with its error and the way back', async () => {
  mockEnsureActiveNetwork.mockRejectedValue(new Error('pref save failed'));
  const view = await render(screen(ALGO));
  await act(async () => {
    fireEvent.press(view.getByText('Switch'));
  });
  expect(view.getByText(PROMPT)).toBeTruthy();
  expect(
    view.getByText("Couldn't switch to Algorand. Try again, or go back.")
  ).toBeTruthy();
  expect(view.queryByText('the form')).toBeNull();
  await fireEvent.press(view.getByText('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('draws the way out in the body text colour, not the muted one that reads as disabled', async () => {
  const { lightTheme } = require('@/constants/themes');
  const view = await render(screen(ALGO));
  expect(StyleSheet.flatten(view.getByText('Cancel').props.style).color).toBe(
    lightTheme.colors.text
  );
});

it('Cancel goes back without switching', async () => {
  const view = await render(screen(ALGO));
  await fireEvent.press(view.getByText('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
});

it('a network the person cannot use offers the way back only', async () => {
  mockAvailable = (id) => id !== ALGO;
  const view = await render(screen(ALGO));
  expect(view.getByText('Enable test networks to use Algorand.')).toBeTruthy();
  expect(view.queryByText('Switch')).toBeNull();
  expect(view.queryByText(PROMPT)).toBeNull();
  expect(view.queryByText('the form')).toBeNull();
  await fireEvent.press(view.getByText('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('a switch away while the content is shown brings the prompt back', async () => {
  useNetworkStore.setState({ currentNetwork: ALGO });
  const view = await render(screen(ALGO));
  expect(view.getByText('the form')).toBeTruthy();
  await act(async () => {
    useNetworkStore.setState({ currentNetwork: VOI });
  });
  expect(view.getByText(PROMPT)).toBeTruthy();
  expect(view.queryByText('the form')).toBeNull();
});

describe('the default way out, when the screen passes no onCancel', () => {
  const unhandled = (
    <RouteNetworkGate
      networkId={ALGO}
      title="Key Registration"
      cancelLabel="Reject"
    >
      <Text>the form</Text>
    </RouteNetworkGate>
  );

  it('goes back when there is a screen to go back to', async () => {
    const view = await render(unhandled);
    await act(async () => {
      fireEvent.press(view.getByText('Reject'));
    });
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
  });

  it('replaces the screen with Home when a link opened it as the only route', async () => {
    mockNavigation.canGoBack.mockReturnValue(false);
    const view = await render(unhandled);
    await act(async () => {
      fireEvent.press(view.getByText('Reject'));
    });
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    // Replaced, not navigated: navigate would push Home and keep the request
    // under it (leaveRoute.test.ts shows the resulting stacks).
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(
      StackActions.replace('Main', { screen: 'Home' })
    );
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
  });
});
