import React from 'react';
import { act, cleanup, render } from '@testing-library/react-native';
import { Linking } from 'react-native';
import ThemedWebView from '../ThemedWebView';
import {
  arrivedByLink,
  clearLinkMarks,
  noteOsLink,
} from '@/services/walletconnect/returnToDapp';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

type ShouldStart = (request: { url: string; isMainFrame?: boolean }) => boolean;
type LoadStart = (event: { nativeEvent: { url: string } }) => void;
let mockShouldStart: ShouldStart | undefined;
let mockLoadStart: LoadStart | undefined;

jest.mock('react-native-webview', () => {
  const { View } = require('react-native');
  return {
    WebView: ({
      onShouldStartLoadWithRequest,
      onLoadStart,
    }: {
      onShouldStartLoadWithRequest: ShouldStart;
      onLoadStart: LoadStart;
    }) => {
      mockShouldStart = onShouldStartLoadWithRequest;
      mockLoadStart = onLoadStart;
      return <View />;
    },
  };
});
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const REQUEST_LINK = 'wc:abc@2/wc?requestId=1&sessionTopic=sessiona';
const requestRef = {
  version: 2 as const,
  kind: 'request' as const,
  topic: 'sessiona',
  id: 1,
};

beforeEach(() => {
  clearLinkMarks();
  mockShouldStart = undefined;
  mockLoadStart = undefined;
});

afterEach(async () => {
  await cleanup();
  clearLinkMarks();
  jest.restoreAllMocks();
});

test('a wc: link a page in the wallet opens is not noted as an OS link when it comes back', async () => {
  // The OS hands the link straight back through the url event, which notes it.
  const openURL = jest
    .spyOn(Linking, 'openURL')
    .mockImplementation(async (url: string) => {
      noteOsLink(url);
    });
  await render(<ThemedWebView source={{ uri: 'https://dapp.example/' }} />);
  // The page loads, so later navigations are no longer the initial load.
  await act(async () => {
    mockLoadStart!({ nativeEvent: { url: 'https://dapp.example/' } });
  });
  expect(mockShouldStart).toBeDefined();
  let allowed: boolean | undefined;
  await act(async () => {
    allowed = mockShouldStart!({ url: REQUEST_LINK, isMainFrame: true });
  });
  expect(allowed).toBe(false);
  expect(openURL).toHaveBeenCalledTimes(1);
  expect(openURL).toHaveBeenCalledWith(REQUEST_LINK);
  expect(arrivedByLink(requestRef)).toBe(false);

  // The same link delivered by the OS from elsewhere later still counts.
  noteOsLink(REQUEST_LINK);
  expect(arrivedByLink(requestRef)).toBe(true);
});
