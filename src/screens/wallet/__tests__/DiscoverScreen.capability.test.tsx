/**
 * The Discover tab stays in the tab bar on every network. Networks without
 * Discover show a notice in place of the WebView.
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';
import { NetworkId } from '@/types/network';
import { useNetworkStore } from '@/store/networkStore';
import DiscoverScreen from '../DiscoverScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: undefined }),
  useNavigation: () => ({
    canGoBack: () => true,
    goBack: jest.fn(),
    dispatch: jest.fn(),
  }),
  StackActions: { replace: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/ThemedWebView', () => {
  const { forwardRef } = require('react');
  const { Text: MockText } = require('react-native');
  return {
    __esModule: true,
    default: forwardRef(function MockWebView({
      source,
    }: {
      source: { uri: string };
    }) {
      return <MockText>{`webview ${source.uri}`}</MockText>;
    }),
  };
});

const networks = useNetworkStore.getState().networks;
afterEach(() => {
  useNetworkStore.setState({ currentNetwork: NetworkId.VOI_MAINNET, networks });
});

it('opens the Discover page on a network with Discover', async () => {
  useNetworkStore.setState({ currentNetwork: NetworkId.VOI_MAINNET });
  const view = await render(<DiscoverScreen />);
  await act(async () => {});
  expect(view.getByText(/^webview /)).toBeTruthy();
  expect(
    view.getByText(/^webview https:\/\/voirewards\.com\/discover\?/)
  ).toBeTruthy();
  expect(view.queryByTestId('capability-unavailable')).toBeNull();
});

it('changes the WebView URL when switching between networks with Discover', async () => {
  const algo = networks[NetworkId.ALGORAND_MAINNET];
  useNetworkStore.setState({ currentNetwork: NetworkId.VOI_MAINNET });
  const view = await render(<DiscoverScreen />);
  await act(async () => {
    useNetworkStore.setState({
      currentNetwork: algo.id,
      networks: {
        ...networks,
        [algo.id]: {
          ...algo,
          capabilities: {
            ...algo.capabilities,
            discover: { url: 'https://algo.example/discover' },
          },
        },
      },
    });
  });
  expect(
    view.getByText(/^webview https:\/\/algo\.example\/discover\?/)
  ).toBeTruthy();
});

it('shows only a notice on a network without Discover', async () => {
  useNetworkStore.setState({ currentNetwork: NetworkId.ALGORAND_MAINNET });
  const view = await render(<DiscoverScreen />);
  await act(async () => {});
  expect(view.getByText("Discover isn't available on Algorand")).toBeTruthy();
  expect(view.queryByText(/^webview /)).toBeNull();
});
