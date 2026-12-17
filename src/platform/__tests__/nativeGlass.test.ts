import { AccessibilityInfo } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useNativeGlass } from '../nativeGlass';

const mockModule = jest.fn();
const mockLoad = jest.fn();
const mockApi = jest.fn();
const mockLiquid = jest.fn();

jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) => mockModule(name),
}));
jest.mock('expo-glass-effect', () => {
  mockLoad();
  return {
    isGlassEffectAPIAvailable: mockApi,
    isLiquidGlassAvailable: mockLiquid,
  };
});

beforeEach(() => {
  mockModule.mockReturnValue({});
  mockApi.mockReturnValue(true);
  mockLiquid.mockReturnValue(true);
});
afterEach(() => {
  jest.restoreAllMocks();
});

function expectUnavailable(os = 'ios') {
  jest.isolateModules(() => {
    require('react-native').Platform.OS = os;
    const { canUseNativeGlass } = require('../nativeGlass');
    expect(canUseNativeGlass()).toBe(false);
    expect(canUseNativeGlass()).toBe(false);
  });
}

it('skips native probes on Android', () => {
  expectUnavailable('android');
  expect(mockModule).not.toHaveBeenCalled();
  expect(mockLoad).not.toHaveBeenCalled();
});

it('never loads glass on a binary without the module', () => {
  mockModule.mockReturnValue(null);
  expectUnavailable();
  expect(mockModule).toHaveBeenCalledWith('ExpoGlassEffect');
  expect(mockModule).toHaveBeenCalledTimes(1);
  expect(mockLoad).not.toHaveBeenCalled();
});

it.each(['API', 'liquid glass'])('requires the %s check to pass', (name) => {
  (name === 'API' ? mockApi : mockLiquid).mockReturnValue(false);
  expectUnavailable();
});

it.each(['module', 'API', 'liquid glass'])(
  'handles a throwing %s probe',
  (name) => {
    const probe =
      name === 'module' ? mockModule : name === 'API' ? mockApi : mockLiquid;
    probe.mockImplementation(() => {
      throw new Error('Unavailable');
    });
    expectUnavailable();
  }
);

it('caches a successful result when all probes pass', () => {
  jest.isolateModules(() => {
    const { canUseNativeGlass } = require('../nativeGlass');
    expect(canUseNativeGlass()).toBe(true);
    expect(canUseNativeGlass()).toBe(true);
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(mockLiquid).toHaveBeenCalledTimes(1);
  });
});

it('respects reduce transparency on mount and when it changes', async () => {
  jest
    .spyOn(AccessibilityInfo, 'isReduceTransparencyEnabled')
    .mockResolvedValue(true);
  const listener = jest.spyOn(AccessibilityInfo, 'addEventListener');
  const { result } = await renderHook(useNativeGlass);
  expect(result.current).toBe(false);
  const change = listener.mock.calls.find(
    ([name]) => name === 'reduceTransparencyChanged'
  )![1];
  await act(() => change(false));
  expect(result.current).toBe(true);
  await act(() => change(true));
  expect(result.current).toBe(false);
});

it('enables native glass when the initial preference permits transparency', async () => {
  jest
    .spyOn(AccessibilityInfo, 'isReduceTransparencyEnabled')
    .mockResolvedValue(false);
  const { result } = await renderHook(useNativeGlass);
  expect(result.current).toBe(true);
});

it('starts a later surface with the last preference read, without waiting', async () => {
  jest
    .spyOn(AccessibilityInfo, 'isReduceTransparencyEnabled')
    .mockResolvedValue(false);
  await renderHook(useNativeGlass);
  jest
    .spyOn(AccessibilityInfo, 'isReduceTransparencyEnabled')
    .mockReturnValue(new Promise(() => {}));
  const { result } = await renderHook(useNativeGlass);
  expect(result.current).toBe(true);
});
