import React from 'react';
import { act, cleanup, render } from '@testing-library/react-native';
import { Platform, StyleSheet } from 'react-native';
import ThemedWebView, { ThemedWebViewRef } from '../ThemedWebView';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';

const mockEvents: string[] = [];

jest.mock('react-native-webview', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    WebView: ({ source }: { source: { uri: string } }) => {
      React.useEffect(() => {
        mockEvents.push(`mount:${source.uri}`);
        return () => mockEvents.push(`unmount:${source.uri}`);
      }, [source.uri]);
      return <View testID={`webview:${source.uri}`} />;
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

beforeEach(() => {
  closeWipeWindow();
  mockEvents.length = 0;
});

afterEach(async () => {
  await cleanup();
  closeWipeWindow();
});

function resetWebViews() {
  openWipeWindow();
  const run = runWipeResets();
  expect(run.failed).not.toContain('webviews');
  const pending = run.pending.filter(({ name }) => name === 'webviews');
  expect(pending).toHaveLength(1);
  return pending[0].done.then(() => {
    mockEvents.push('reset-resolved');
  });
}

test('retires a mounted WebView and resolves only after its unmount', async () => {
  const ref = React.createRef<ThemedWebViewRef>();
  const style = { height: 123 };
  const view = await render(
    <ThemedWebView ref={ref} source={{ uri: 'first' }} style={style} />
  );
  expect(view.getByTestId('webview:first')).toBeTruthy();
  let done: Promise<unknown> | undefined;
  await act(async () => {
    done = resetWebViews();
    await Promise.resolve();
    expect(mockEvents).toEqual(['mount:first']);
  });
  await done;
  expect(mockEvents).toEqual([
    'mount:first',
    'unmount:first',
    'reset-resolved',
  ]);
  expect(view.queryByTestId('webview:first')).toBeNull();
  expect(view.toJSON()).toMatchObject({ children: [] });
  expect(StyleSheet.flatten(view.toJSON()!.props.style)).toEqual({
    flex: 1,
    height: 123,
  });
  closeWipeWindow();
  await act(() => {
    ref.current!.reload();
    ref.current!.goBack();
    ref.current!.goForward();
    ref.current!.injectJavaScript('void 0');
    ref.current!.resetLoadingState();
  });
  await view.rerender(
    <ThemedWebView ref={ref} source={{ uri: 'changed' }} style={style} />
  );
  expect(view.toJSON()).toMatchObject({ children: [] });
  expect(mockEvents).toHaveLength(3);
});

test('adds no pending or failed webviews reset when none are mounted', () => {
  openWipeWindow();
  const run = runWipeResets();
  expect(run.pending.map(({ name }) => name)).not.toContain('webviews');
  expect(run.failed).not.toContain('webviews');
});

test('a mount during the wipe stays retired after the window closes', async () => {
  openWipeWindow();
  runWipeResets();
  const view = await render(<ThemedWebView source={{ uri: 'during' }} />);
  expect(view.toJSON()).toMatchObject({ children: [] });
  expect(mockEvents).toEqual([]);
  closeWipeWindow();
  await view.rerender(<ThemedWebView source={{ uri: 'after' }} />);
  expect(view.toJSON()).toMatchObject({ children: [] });
  expect(mockEvents).toEqual([]);
});

test('a new instance after the wipe window closes renders normally', async () => {
  openWipeWindow();
  runWipeResets();
  closeWipeWindow();
  const view = await render(<ThemedWebView source={{ uri: 'new' }} />);
  expect(view.getByTestId('webview:new')).toBeTruthy();
  expect(mockEvents).toEqual(['mount:new']);
});

test('one reset waits for both mounted instances to unmount', async () => {
  const view = await render(
    <>
      <ThemedWebView source={{ uri: 'first' }} />
      <ThemedWebView source={{ uri: 'second' }} />
    </>
  );
  let done: Promise<unknown> | undefined;
  await act(async () => {
    done = resetWebViews();
    await Promise.resolve();
    expect(mockEvents).toEqual(['mount:first', 'mount:second']);
  });
  await done;
  expect(mockEvents).toEqual([
    'mount:first',
    'mount:second',
    'unmount:first',
    'unmount:second',
    'reset-resolved',
  ]);
  expect(view.queryByTestId('webview:first')).toBeNull();
  expect(view.queryByTestId('webview:second')).toBeNull();
});

test('unmounting the host also settles its pending retirement', async () => {
  const view = await render(<ThemedWebView source={{ uri: 'first' }} />);
  let done: Promise<unknown> | undefined;
  await act(async () => {
    done = resetWebViews();
    await view.unmount();
  });
  await done;
  expect(mockEvents).toEqual([
    'mount:first',
    'unmount:first',
    'reset-resolved',
  ]);
  const run = runWipeResets();
  expect(run.pending.map(({ name }) => name)).not.toContain('webviews');
});

test('another reset of an already retired instance settles', async () => {
  await render(<ThemedWebView source={{ uri: 'first' }} />);
  let done: Promise<unknown> | undefined;
  await act(() => {
    done = resetWebViews();
  });
  await done;
  await act(async () => {
    await resetWebViews();
  });
  expect(mockEvents).toEqual([
    'mount:first',
    'unmount:first',
    'reset-resolved',
    'reset-resolved',
  ]);
});

test('the web iframe path also retires', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  try {
    const view = await render(<ThemedWebView source={{ uri: 'web' }} />);
    expect(view.toJSON()).toMatchObject({
      children: expect.arrayContaining([
        expect.objectContaining({
          type: 'iframe',
          props: expect.objectContaining({ src: 'web' }),
        }),
      ]),
    });
    let done: Promise<unknown> | undefined;
    await act(() => {
      done = resetWebViews();
    });
    await done;
    expect(view.toJSON()).toMatchObject({ children: [] });
  } finally {
    os.restore();
  }
});
