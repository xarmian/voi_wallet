import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import BackupWarningBanner from '../BackupWarningBanner';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));

it('opens backup from one labeled warning with the full explanation', async () => {
  const onPress = jest.fn();
  const view = await render(<BackupWarningBanner onPress={onPress} />);
  expect(view.getByText('Back up your recovery phrase')).toBeTruthy();
  expect(
    view.getByText(
      'This account is not backed up. If you lose this device, the funds in it are gone.'
    )
  ).toBeTruthy();
  const button = view.getByRole('button', {
    name: 'Recovery phrase not confirmed. Tap to back up this account.',
  });
  expect(view.getAllByRole('button')).toHaveLength(1);
  expect(button).toBe(view.getByTestId('home-backup-warning-banner'));
  await fireEvent.press(button);
  expect(onPress).toHaveBeenCalledTimes(1);
});
