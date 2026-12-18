import Svg from 'react-native-svg';
import { darkTheme } from '@/constants/themes';
import {
  __resetCoastRasterForTests,
  captureRaster,
  getRasterUri,
  rasterKey,
  subscribe,
} from '../coastRaster';

const mockExists = jest.fn(() => false);
const mockSize = jest.fn(() => 1024);
const mockCreate = jest.fn();
const mockWrittenUris: string[] = [];
const mockWrite = jest.fn(async function (this: { uri: string }) {
  mockWrittenUris.push(this.uri);
});
const mockDelete = jest.fn();
const mockMove = jest.fn(async function (
  this: { uri: string },
  destination: { uri: string },
  _options?: { overwrite?: boolean }
) {
  this.uri = destination.uri;
});

jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    uri: string;
    constructor(directory: string, name: string) {
      this.uri = `${directory}/${name}`;
    }
    get exists() {
      return mockExists();
    }
    get size() {
      return mockSize();
    }
    create = mockCreate;
    write = mockWrite;
    delete = mockDelete;
    move = mockMove;
  },
}));

const colors = darkTheme.backdrop;
const key = rasterKey(colors);
const toDataURL = jest.fn<void, Parameters<Svg['toDataURL']>>();
const svg = new Svg({});
svg.toDataURL = toDataURL;

beforeEach(() => {
  __resetCoastRasterForTests();
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('keys the colors independently of property order', () => {
  const { sky, ...rest } = colors;
  expect(rasterKey({ ...rest, sky })).toBe(key);
  expect(rasterKey({ ...rest, sky: '#abcdef' })).not.toBe(key);
});

it('checks for a missing file only once per key', () => {
  expect(getRasterUri(key)).toBeUndefined();
  expect(getRasterUri(key)).toBeUndefined();
  expect(mockExists).toHaveBeenCalledTimes(1);
});

it('treats a failed filesystem lookup as a miss', () => {
  mockExists.mockImplementationOnce(() => {
    throw new Error('unavailable');
  });
  expect(getRasterUri(key)).toBeUndefined();
  expect(mockExists).toHaveBeenCalledTimes(1);
});

it('treats an empty PNG left by an interrupted write as a miss', () => {
  mockExists.mockImplementationOnce(() => true);
  mockSize.mockImplementationOnce(() => 0);
  expect(getRasterUri(key)).toBeUndefined();
});

it('reuses an existing versioned PNG on the first lookup without capturing', () => {
  mockExists.mockReturnValueOnce(true);
  const uri = getRasterUri(key);
  expect(uri).toMatch(/^file:\/\/\/cache\/coast-v1-[a-z0-9]+\.png$/);
  captureRaster(key, svg);
  expect(getRasterUri(key)).toBe(uri);
  expect(mockExists).toHaveBeenCalledTimes(1);
  expect(toDataURL).not.toHaveBeenCalled();
});

it('shares one capture, publishing only after the base64 write completes', async () => {
  const listener = jest.fn();
  const unsubscribe = subscribe(listener);
  const removed = jest.fn();
  subscribe(removed)();

  captureRaster(key, svg);
  captureRaster(key, svg);
  expect(toDataURL).toHaveBeenCalledTimes(1);
  expect(toDataURL).toHaveBeenCalledWith(expect.any(Function));
  const done = toDataURL.mock.calls[0][0]('cG5n');
  expect(getRasterUri(key)).toBeUndefined();
  expect(listener).not.toHaveBeenCalled();
  await done;
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockWrite).toHaveBeenCalledWith('cG5n', { encoding: 'base64' });
  const uri = getRasterUri(key);
  expect(uri).toMatch(/^file:\/\/\/cache\/coast-v1-[a-z0-9]+\.png$/);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(removed).not.toHaveBeenCalled();
  captureRaster(key, svg);
  expect(toDataURL).toHaveBeenCalledTimes(1);
  unsubscribe();

  __resetCoastRasterForTests();
  mockExists.mockReturnValueOnce(true);
  expect(getRasterUri(key)).toBe(uri);
});

it('writes a temporary file and moves it over the cached PNG only when complete', async () => {
  captureRaster(key, svg);
  await toDataURL.mock.calls[0][0]('cG5n');
  expect(mockWrittenUris.at(-1)).toMatch(
    /^file:\/\/\/cache\/coast-v1-[a-z0-9]+\.png\.tmp$/
  );
  expect(mockMove).toHaveBeenCalledTimes(1);
  const [destination, options] = mockMove.mock.calls[0];
  expect(destination.uri).toMatch(
    /^file:\/\/\/cache\/coast-v1-[a-z0-9]+\.png$/
  );
  expect(options).toEqual({ overwrite: true });
  expect(getRasterUri(key)).toBe(destination.uri);
});

it.each(['throw', 'reject'])(
  'keeps the live scene after a write failure (%s)',
  async (failure) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const listener = jest.fn();
    subscribe(listener);
    const error = new Error('private details');
    if (failure === 'throw') {
      mockWrite.mockImplementationOnce(() => {
        throw error;
      });
    } else {
      mockWrite.mockRejectedValueOnce(error);
    }
    captureRaster(key, svg);
    await toDataURL.mock.calls[0][0]('cG5n');
    expect(getRasterUri(key)).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('Failed to cache coast backdrop');
    expect(mockDelete).toHaveBeenCalledTimes(1);
    captureRaster(key, svg);
    expect(toDataURL).toHaveBeenCalledTimes(1);
  }
);
