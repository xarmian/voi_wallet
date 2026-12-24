import { renderHook } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { useAttentionPulse } from '../useAttentionPulse';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

let mockReduced = false;
jest.mock('../useReducedMotion', () => ({
  useReducedMotion: () => mockReduced,
}));

// Animations are kept as plain data, so the style shows what was assigned.
const mockWithRepeat = jest.fn();
jest.mock('react-native-reanimated', () => {
  const mock = jest.requireActual('react-native-reanimated/mock');
  return {
    ...mock,
    useSharedValue: (initial: number) =>
      require('react').useRef(mock.useSharedValue(initial)).current,
    withTiming: (to: number, config: { duration: number }) => ({
      to,
      duration: config.duration,
    }),
    withSequence: (...steps: unknown[]) => steps,
    withRepeat: (steps: unknown, count: number, reverse?: boolean) => {
      mockWithRepeat(steps, count, reverse);
      return { steps, count };
    },
  };
});

beforeEach(() => {
  mockReduced = false;
});

const renderPulse = async (active?: boolean) => {
  const view = await renderHook(
    (props: { active?: boolean }) => useAttentionPulse(props.active),
    { initialProps: { active } }
  );
  const update = async (next?: boolean) => {
    await view.rerender({ active: next });
    // The mock reads the value while rendering, before the effect sets it.
    await view.rerender({ active: next });
  };
  await update(active);
  // The mocked useAnimatedStyle returns the style itself.
  const scale = () => {
    const style = view.result.current as unknown as {
      transform: { scale: unknown }[];
    };
    return style.transform[0].scale;
  };
  return { update, scale };
};

it('starts one finite repeat whose rounds go up and back to the resting size', async () => {
  const { scale } = await renderPulse();

  expect(mockWithRepeat).toHaveBeenCalledTimes(1);
  const [steps, count, reverse] = mockWithRepeat.mock.calls[0];
  expect(Number.isFinite(count)).toBe(true);
  expect(count).toBeGreaterThan(0);
  expect(reverse).toBeFalsy();
  const duration = lightTheme.motion.hold;
  expect(steps).toEqual([
    { to: 1.1, duration },
    { to: 1, duration },
  ]);
  expect(scale()).toEqual({ steps, count });
});

it('rests while inactive', async () => {
  const { scale } = await renderPulse(false);

  expect(mockWithRepeat).not.toHaveBeenCalled();
  expect(scale()).toBe(1);
});

it('rests under Reduce Motion', async () => {
  mockReduced = true;
  const { scale } = await renderPulse();

  expect(mockWithRepeat).not.toHaveBeenCalled();
  expect(scale()).toBe(1);
});

it('stops a running pulse when Reduce Motion is turned on', async () => {
  const { update, scale } = await renderPulse();
  mockReduced = true;
  await update();

  expect(mockWithRepeat).toHaveBeenCalledTimes(1);
  expect(scale()).toBe(1);
});

it('stops when it becomes inactive and pulses again when active', async () => {
  const { update, scale } = await renderPulse(true);
  await update(false);
  expect(mockWithRepeat).toHaveBeenCalledTimes(1);
  expect(scale()).toBe(1);

  await update(true);
  expect(mockWithRepeat).toHaveBeenCalledTimes(2);
  expect(mockWithRepeat.mock.calls[1]).toEqual(mockWithRepeat.mock.calls[0]);
});
