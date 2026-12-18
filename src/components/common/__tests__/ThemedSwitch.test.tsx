import React from 'react';
import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { ThemedSwitch } from '../ThemedSwitch';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

const { colors } = lightTheme;

it('uses the themed track, background and thumb by default', async () => {
  const view = await render(<ThemedSwitch />);
  const control = view.getByRole('switch');
  expect(control.props.tintColor).toBe(colors.switchTrackOff);
  expect(control.props.onTintColor).toBe(colors.primary);
  expect(control.props.thumbTintColor).toBe(colors.buttonText);
  expect(control).toHaveStyle({ backgroundColor: colors.switchTrackOff });
});

it('keeps a custom on color and fills in the off color', async () => {
  const view = await render(
    <ThemedSwitch trackColor={{ true: colors.border }} />
  );
  const control = view.getByRole('switch');
  expect(control.props.onTintColor).toBe(colors.border);
  expect(control.props.tintColor).toBe(colors.switchTrackOff);
});
