import React from 'react';
import { Dimensions, Platform, StyleSheet } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import Svg from 'react-native-svg';
import * as coastRaster from '../coastRaster';
import { darkTheme, lightTheme } from '@/constants/themes';
import { CoastBackdrop } from '../CoastBackdrop';

const mockThemeContext = React.createContext(darkTheme);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('react').useContext(mockThemeContext) }),
}));

jest.mock('expo-image', () => ({ Image: 'ExpoImage' }));

const mockExists = jest.fn(() => false);
const mockUri = 'file:///cache/coast.png';
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    uri = mockUri;
    get exists() {
      return mockExists();
    }
    size = 1024;
    create() {}
    async write() {}
    async move() {}
  },
}));

const svgs = () =>
  screen.container.queryAll(
    (node) =>
      node.type === 'RNSVGSvgView' || node.type === 'RNSVGSvgViewAndroid'
  );
const images = () =>
  screen.container.queryAll((node) => node.type === 'ExpoImage');

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  coastRaster.__resetCoastRasterForTests();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function primeRaster() {
  mockExists.mockReturnValueOnce(true);
  expect(
    coastRaster.getRasterUri(coastRaster.rasterKey(darkTheme.backdrop))
  ).toBe(mockUri);
}

it('dims the moon and halo only in the world scene', async () => {
  async function opacities(variant: 'world' | 'hero') {
    const { container } = await render(<CoastBackdrop variant={variant} />);
    return container
      .queryAll((node) => node.type === 'RNSVGEllipse')
      .map((node) => node.props.opacity);
  }
  const opacity = darkTheme.backdrop.sunOpacity;
  expect(opacity).toBeDefined();
  expect(await opacities('world')).toEqual([opacity, opacity]);
  expect(await opacities('hero')).toEqual([undefined, undefined]);
});

it('stretches the cached image over the Android world without an SVG', async () => {
  mockExists.mockReturnValueOnce(true);
  await render(<CoastBackdrop variant="world" />);
  expect(svgs()).toHaveLength(0);
  expect(images()).toHaveLength(1);
  expect(images()[0].props).toMatchObject({
    source: { uri: mockUri },
    contentFit: 'fill',
    style: StyleSheet.absoluteFill,
    cachePolicy: 'memory',
    transition: null,
    pointerEvents: 'none',
    accessible: false,
  });
});

it('renders the live Android world while the file is missing', async () => {
  await render(<CoastBackdrop variant="world" />);
  expect(mockExists).toHaveBeenCalledTimes(1);
  expect(svgs()).toHaveLength(1);
  expect(images()).toHaveLength(0);
});

it.each(['hero', 'wide', 'small'] as const)(
  'keeps the Android %s SVG with a cached world',
  async (variant) => {
    primeRaster();
    await render(<CoastBackdrop variant={variant} />);
    expect(svgs()).toHaveLength(1);
    expect(images()).toHaveLength(0);
  }
);

it.each(['ios', 'web'] as const)(
  'keeps the %s world SVG with a cached world',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    primeRaster();
    await render(<CoastBackdrop variant="world" />);
    expect(svgs()).toHaveLength(1);
    expect(images()).toHaveLength(0);
  }
);

it('switches all mounted Android worlds to the same image after capture', async () => {
  await render(
    <>
      <CoastBackdrop variant="world" />
      <CoastBackdrop variant="world" />
    </>
  );
  expect(svgs()).toHaveLength(2);
  const svg = new Svg({});
  svg.toDataURL = (callback) => callback('cG5n');
  await act(async () => {
    coastRaster.captureRaster(coastRaster.rasterKey(darkTheme.backdrop), svg);
  });
  expect(svgs()).toHaveLength(0);
  expect(images().map((image) => image.props.source.uri)).toEqual([
    mockUri,
    mockUri,
  ]);
});

function trackCaptures() {
  jest.useFakeTimers();
  return jest.spyOn(coastRaster, 'captureRaster').mockImplementation(() => {});
}

function layout(widthRatio: number, heightRatio: number) {
  const { width, height } = Dimensions.get('window');
  return fireEvent(svgs()[0].parent!, 'layout', {
    nativeEvent: {
      layout: { width: width * widthRatio, height: height * heightRatio },
    },
  });
}

it('waits one second after both dimensions reach 75% of the window', async () => {
  const capture = trackCaptures();
  await render(<CoastBackdrop variant="world" />);
  await layout(0.74, 1);
  jest.advanceTimersByTime(1000);
  await layout(1, 0.74);
  jest.advanceTimersByTime(1000);
  expect(capture).not.toHaveBeenCalled();

  await layout(0.75, 0.75);
  jest.advanceTimersByTime(500);
  await layout(1, 1);
  jest.advanceTimersByTime(499);
  expect(capture).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(capture).toHaveBeenCalledWith(
    coastRaster.rasterKey(darkTheme.backdrop),
    expect.any(Svg)
  );
  jest.advanceTimersByTime(1000);
  expect(capture).toHaveBeenCalledTimes(1);
});

it('captures from a tab screen whose content stops above the tab bar', async () => {
  const capture = trackCaptures();
  await render(<CoastBackdrop variant="world" />);
  // Measured on a 411x914 dp Android window: tab and stack screens lay out at 411x814.
  await layout(1, 814 / 914);
  jest.advanceTimersByTime(1000);
  expect(capture).toHaveBeenCalledTimes(1);
});

async function renderScreen(focused: boolean) {
  const listeners = new Map<string, () => void>();
  const navigation = {
    isFocused: () => focused,
    addListener(event: string, listener: () => void) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
  };
  await render(
    <NavigationContext.Provider
      value={
        navigation as unknown as React.ContextType<typeof NavigationContext>
      }
    >
      <CoastBackdrop variant="world" />
    </NavigationContext.Provider>
  );
  await layout(1, 1);
  return (next: boolean) =>
    act(async () => {
      focused = next;
      listeners.get(next ? 'focus' : 'blur')?.();
    });
}

it('waits for focus and cancels both the initial capture and retries on blur', async () => {
  const capture = trackCaptures();
  const setFocused = await renderScreen(false);
  jest.advanceTimersByTime(5000);
  expect(capture).not.toHaveBeenCalled();

  await setFocused(true);
  jest.advanceTimersByTime(999);
  await setFocused(false);
  jest.advanceTimersByTime(1000);
  expect(capture).not.toHaveBeenCalled();

  await setFocused(true);
  jest.advanceTimersByTime(999);
  expect(capture).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(capture).toHaveBeenCalledTimes(1);
  await setFocused(false);
  jest.advanceTimersByTime(4000);
  expect(capture).toHaveBeenCalledTimes(1);
});

it('captures after one second and retries every two seconds outside a navigator', async () => {
  const capture = trackCaptures();
  await render(<CoastBackdrop variant="world" />);
  await layout(1, 1);
  jest.advanceTimersByTime(1000);
  expect(capture).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1999);
  expect(capture).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1);
  expect(capture).toHaveBeenCalledTimes(2);
  jest.advanceTimersByTime(2000);
  expect(capture).toHaveBeenCalledTimes(3);
});

it('retries a silent SVG after four seconds on a focused screen', async () => {
  jest.useFakeTimers();
  const toDataURL = jest.fn<void, Parameters<Svg['toDataURL']>>();
  const { captureRaster } = coastRaster;
  jest.spyOn(coastRaster, 'captureRaster').mockImplementation((key, svg) => {
    svg.toDataURL = toDataURL;
    captureRaster(key, svg);
  });
  await renderScreen(true);
  jest.advanceTimersByTime(1000);
  expect(toDataURL).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(3999);
  expect(toDataURL).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1);
  expect(toDataURL).toHaveBeenCalledTimes(2);
  await act(async () => {
    await toDataURL.mock.calls[1][0]('cG5n');
  });
  expect(images()).toHaveLength(1);
  jest.advanceTimersByTime(4000);
  expect(toDataURL).toHaveBeenCalledTimes(2);
});

it('cancels a pending capture when the view shrinks or unmounts', async () => {
  const capture = trackCaptures();
  const view = await render(<CoastBackdrop variant="world" />);
  await layout(1, 1);
  await layout(1, 0.5);
  jest.advanceTimersByTime(1000);
  expect(capture).not.toHaveBeenCalled();
  await layout(1, 1);
  await view.unmount();
  jest.advanceTimersByTime(1000);
  expect(capture).not.toHaveBeenCalled();
});

it('cancels the old timer and captures the new theme after a theme change', async () => {
  const capture = trackCaptures();
  const world = (theme: typeof darkTheme) => (
    <mockThemeContext.Provider value={theme}>
      <CoastBackdrop variant="world" />
    </mockThemeContext.Provider>
  );
  const view = await render(world(darkTheme));
  await layout(1, 1);
  jest.advanceTimersByTime(500);
  await view.rerender(world(lightTheme));
  await layout(1, 1);
  jest.advanceTimersByTime(500);
  expect(capture).not.toHaveBeenCalled();
  jest.advanceTimersByTime(500);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(capture).toHaveBeenCalledWith(
    coastRaster.rasterKey(lightTheme.backdrop),
    expect.any(Svg)
  );
});
