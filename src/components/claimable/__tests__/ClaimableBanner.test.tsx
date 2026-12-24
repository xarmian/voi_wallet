import React from 'react';
import { render } from '@testing-library/react-native';

import ClaimableBanner from '../ClaimableBanner';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));

const mockUseReducedMotion = jest.fn(() => false);
jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => mockUseReducedMotion(),
}));

const mockWithRepeat = jest.fn();
jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual('react-native-reanimated/mock');
  return {
    ...actual,
    __esModule: true,
    default: actual.default ?? actual,
    withRepeat: (...args: unknown[]) => {
      mockWithRepeat(...args);
      return 0;
    },
  };
});

beforeEach(() => {
  mockUseReducedMotion.mockReturnValue(false);
});

it('pulses the icon a finite number of times', async () => {
  await render(<ClaimableBanner count={2} onPress={jest.fn()} />);

  expect(mockWithRepeat).toHaveBeenCalledTimes(1);
  const count = mockWithRepeat.mock.calls[0][1];
  expect(Number.isFinite(count)).toBe(true);
  expect(count).toBeGreaterThan(0);
});

it('does not pulse under Reduce Motion', async () => {
  mockUseReducedMotion.mockReturnValue(true);
  const { getByText } = await render(
    <ClaimableBanner count={2} onPress={jest.fn()} />
  );

  expect(getByText('You have 2 tokens to claim')).toBeTruthy();
  expect(mockWithRepeat).not.toHaveBeenCalled();
});
