import React from 'react';
import { render } from '@testing-library/react-native';
import BackupProgressModal from '../BackupProgressModal';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

it.each([
  ['backup', 'Creating Backup', 'Saving file'],
  ['restore', 'Restoring Wallet', 'Decrypting'],
] as const)('shows %s steps only when visible', async (mode, title, step) => {
  const element = (visible: boolean) => (
    <BackupProgressModal visible={visible} mode={mode} progress={null} />
  );
  const view = await render(element(true));
  expect(view.getByText(title)).toBeTruthy();
  expect(view.getByText(step)).toBeTruthy();
  expect(view.queryAllByRole('button')).toHaveLength(0);
  await view.rerender(element(false));
  expect(view.queryByText(title)).toBeNull();
});
