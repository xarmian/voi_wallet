/**
 * Every navigation of a page in the wallet's browser goes through
 * react-native-webview's own decision first (createOnShouldStartLoadWithRequest,
 * WebViewShared.tsx): a URL outside `originWhitelist` is opened by the library
 * and never reaches ThemedWebView's handler. These tests drive that real
 * decision with the props ThemedWebView passes to the WebView, so a `wc:` or
 * `voi://` link a page opens is checked where it is actually decided.
 */
import React from 'react';
import { act, cleanup, render } from '@testing-library/react-native';
import { Linking } from 'react-native';
import ThemedWebView, { passesDefaultWhitelist } from '../ThemedWebView';
import {
  arrivedByLink,
  clearLinkMarks,
  noteOsLink,
  noteSelfOpenedLink,
} from '@/services/walletconnect/returnToDapp';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('@/services/walletconnect/returnToDapp', () => {
  const actual = jest.requireActual('@/services/walletconnect/returnToDapp');
  return {
    ...actual,
    noteSelfOpenedLink: jest.fn((url: unknown) =>
      actual.noteSelfOpenedLink(url)
    ),
  };
});

type NativeRequest = {
  url: string;
  lockIdentifier: number;
  isMainFrame?: boolean;
  mainDocumentURL?: string;
};
type WebViewProps = {
  originWhitelist?: readonly string[];
  onShouldStartLoadWithRequest?: (request: NativeRequest) => boolean;
  onLoadStart?: (event: { nativeEvent: { url: string } }) => void;
};
let mockProps: WebViewProps | undefined;

jest.mock('react-native-webview', () => {
  const { View } = require('react-native');
  return {
    WebView: (props: WebViewProps) => {
      mockProps = props;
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

// The library's own navigation decision, loaded from its source.
const { createOnShouldStartLoadWithRequest, defaultOriginWhitelist } =
  jest.requireActual('react-native-webview/src/WebViewShared');

const PAIRING_LINK = 'wc:abc@2?relay-protocol=irn&symKey=00';
const WAKE_LINK = 'voi://wc?requestId=1&sessionTopic=abc';
const DAPP = 'https://dapp.example/';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** The verdict the library hands the native side for `url`. */
function navigate(
  url: string,
  extra: Partial<NativeRequest> = {},
  props: WebViewProps = mockProps!
): boolean {
  const loadRequest = jest.fn();
  // The library's WebView defaults originWhitelist exactly like this.
  const decide = createOnShouldStartLoadWithRequest(
    loadRequest,
    props.originWhitelist ?? defaultOriginWhitelist,
    props.onShouldStartLoadWithRequest
  );
  decide({
    nativeEvent: { url, lockIdentifier: 1, isMainFrame: true, ...extra },
  });
  expect(loadRequest).toHaveBeenCalledTimes(1);
  return loadRequest.mock.calls[0][0];
}

let canOpenURL: jest.SpyInstance;
let openURL: jest.SpyInstance;
let warn: jest.SpyInstance;
let custom: jest.Mock;

async function renderLoaded() {
  await render(
    <ThemedWebView
      source={{ uri: DAPP }}
      onShouldStartLoadWithRequest={custom}
    />
  );
  // The page loads, so later navigations are no longer the initial load.
  await act(async () => {
    mockProps!.onLoadStart!({ nativeEvent: { url: DAPP } });
  });
}

beforeEach(() => {
  clearLinkMarks();
  mockProps = undefined;
  (noteSelfOpenedLink as jest.Mock).mockClear();
  canOpenURL = jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  custom = jest.fn(() => true);
});

afterEach(async () => {
  await cleanup();
  clearLinkMarks();
  jest.restoreAllMocks();
});

test('the WebView lets every navigation reach the wallet handler', async () => {
  await renderLoaded();
  expect(mockProps!.originWhitelist).toEqual(['*']);
});

describe.each([
  ['a wc: pairing link', PAIRING_LINK],
  ['a voi://wc wake link', WAKE_LINK],
])('%s a page opens', (_name, url) => {
  it('is recorded as self-opened, opened when supported, and not loaded', async () => {
    await renderLoaded();
    const allowed = navigate(url);
    await flush();
    expect(allowed).toBe(false);
    expect(noteSelfOpenedLink).toHaveBeenCalledWith(url);
    expect(canOpenURL).toHaveBeenCalledWith(url);
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(url);
    expect(custom).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('is not opened when no app handles it, and the warning names no link', async () => {
    canOpenURL.mockResolvedValue(false);
    await renderLoaded();
    const allowed = navigate(url);
    await flush();
    expect(allowed).toBe(false);
    expect(noteSelfOpenedLink).toHaveBeenCalledWith(url);
    expect(openURL).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const printed = JSON.stringify(warn.mock.calls);
    expect(printed).not.toContain('symKey');
    expect(printed).not.toContain('wc:');
    expect(printed).not.toContain('voi:');
    expect(printed).not.toContain('sessionTopic');
  });

  it('a failed check warns without the link', async () => {
    canOpenURL.mockRejectedValue(new Error(`cannot open ${url}`));
    await renderLoaded();
    expect(navigate(url)).toBe(false);
    await flush();
    expect(noteSelfOpenedLink).toHaveBeenCalledWith(url);
    expect(openURL).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    // Fixed text only: the error names the link.
    expect(
      warn.mock.calls[0].every((arg: unknown) => typeof arg === 'string')
    ).toBe(true);
    const printed = JSON.stringify(warn.mock.calls);
    expect(printed).not.toContain('symKey');
    expect(printed).not.toContain('wc:');
    expect(printed).not.toContain('voi:');
  });
});

test('a wake link the page opened, handed back by the OS, offers no return', async () => {
  openURL.mockImplementation(async (url: string) => {
    noteOsLink(url);
  });
  const ref = {
    version: 2 as const,
    kind: 'request' as const,
    topic: 'abc',
    id: 1,
  };
  await renderLoaded();
  expect(navigate(WAKE_LINK)).toBe(false);
  await flush();
  expect(openURL).toHaveBeenCalledWith(WAKE_LINK);
  expect(arrivedByLink(ref)).toBe(false);

  // The same link delivered by the OS from elsewhere later still counts.
  noteOsLink(WAKE_LINK);
  expect(arrivedByLink(ref)).toBe(true);
});

test('a wc: link is handled before the initial load too, without the custom handler', async () => {
  await render(
    <ThemedWebView
      source={{ uri: DAPP }}
      onShouldStartLoadWithRequest={custom}
    />
  );
  expect(navigate(PAIRING_LINK)).toBe(false);
  await flush();
  expect(noteSelfOpenedLink).toHaveBeenCalledWith(PAIRING_LINK);
  expect(openURL).toHaveBeenCalledWith(PAIRING_LINK);
  expect(custom).not.toHaveBeenCalled();
});

test('about:blank in a frame loads and opens nothing', async () => {
  await renderLoaded();
  expect(navigate('about:blank', { isMainFrame: false })).toBe(true);
  await flush();
  expect(noteSelfOpenedLink).not.toHaveBeenCalled();
  expect(canOpenURL).not.toHaveBeenCalled();
  expect(openURL).not.toHaveBeenCalled();
});

test('a page on the allowed origin loads as before', async () => {
  await renderLoaded();
  expect(navigate('https://dapp.example/next')).toBe(true);
  await flush();
  expect(custom).toHaveBeenCalledTimes(1);
  expect(noteSelfOpenedLink).not.toHaveBeenCalled();
  expect(canOpenURL).not.toHaveBeenCalled();
  expect(openURL).not.toHaveBeenCalled();
});

test('a page on another origin still opens in the system browser', async () => {
  custom.mockReturnValue(undefined);
  await renderLoaded();
  expect(navigate('https://other.example/')).toBe(false);
  await flush();
  expect(custom).toHaveBeenCalledTimes(1);
  expect(noteSelfOpenedLink).toHaveBeenCalledWith('https://other.example/');
  expect(canOpenURL).not.toHaveBeenCalled();
  expect(openURL).toHaveBeenCalledWith('https://other.example/');
});

test('a page on another origin that fails to open warns without the link', async () => {
  const link =
    'https://www.getvoi.app/wc?uri=wc%3Aabc%402%3Frelay-protocol%3Dirn%26symKey%3D00';
  custom.mockReturnValue(undefined);
  openURL.mockRejectedValue(new Error(`Unable to open URL: ${link}`));
  await renderLoaded();
  expect(navigate(link)).toBe(false);
  await flush();
  expect(openURL).toHaveBeenCalledWith(link);
  expect(warn).toHaveBeenCalledTimes(1);
  // Fixed text only: the error names the link.
  expect(
    warn.mock.calls[0].every((arg: unknown) => typeof arg === 'string')
  ).toBe(true);
  const printed = JSON.stringify(warn.mock.calls);
  expect(printed).not.toContain('symKey');
  expect(printed).not.toContain('getvoi.app');
});

describe('passesDefaultWhitelist matches the library default whitelist', () => {
  it.each([
    ['https://dapp.example/', true],
    ['http://dapp.example/x', true],
    ['https://', true],
    ['about:blank', true],
    ['about:blank#top', true],
    ['about:srcdoc', false],
    [PAIRING_LINK, false],
    [WAKE_LINK, false],
    ['wc:', false],
    ['voi://wc', false],
    ['HTTPS://dapp.example/', false],
    ['httpsx://dapp.example/', false],
    ['mailto:a@b.example', false],
    ['tel:123', false],
    ['javascript:alert(1)', false],
    ['data:text/html,x', false],
    ['intent://x#Intent;end', false],
    ['x:y', false],
    ['', false],
  ])('%s -> %s', (url, expected) => {
    expect(passesDefaultWhitelist(url)).toBe(expected);
    // The library itself: a URL that passes reaches the handler.
    canOpenURL.mockResolvedValue(false);
    const handler = jest.fn(() => true);
    navigate(url, {}, { onShouldStartLoadWithRequest: handler });
    expect(handler.mock.calls.length > 0).toBe(expected);
  });
});
