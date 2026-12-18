import React from 'react';
import { Dimensions, Platform, StyleSheet } from 'react-native';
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

it('waits one second after both dimensions reach 90% of the window', async () => {
  const capture = trackCaptures();
  await render(<CoastBackdrop variant="world" />);
  await layout(0.89, 1);
  jest.advanceTimersByTime(1000);
  await layout(1, 0.89);
  jest.advanceTimersByTime(1000);
  expect(capture).not.toHaveBeenCalled();

  await layout(0.9, 0.9);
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
