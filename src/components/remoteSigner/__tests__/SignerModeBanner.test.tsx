import React from 'react';
import { render } from '@testing-library/react-native';

import SignerModeBanner from '../SignerModeBanner';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('@/components/common/Ionicons', () => {
  const { View } = require('react-native');
  return {
    Ionicons: ({ name }: { name: string }) => <View testID={`icon-${name}`} />,
  };
});

jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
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

it('shows a still shield when motion is allowed', async () => {
  const { getByTestId } = await render(
    <SignerModeBanner onScanPress={jest.fn()} />
  );

  expect(getByTestId('icon-shield-checkmark')).toBeTruthy();
  expect(mockWithRepeat).not.toHaveBeenCalled();
});
