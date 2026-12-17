import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import AssetFilterModal from '../AssetFilterModal';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 34, top: 47 }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/platform/nativeGlass', () => ({ useNativeGlass: () => false }));

const settings = {
  sortBy: 'balance',
  sortOrder: 'desc',
  balanceThreshold: null,
  valueThreshold: null,
  nativeTokensFirst: true,
} as const;
const props = {
  visible: true,
  currentSettings: settings,
  onApply: jest.fn(),
  onClose: jest.fn(),
  onReset: jest.fn(),
};
it('keeps the editable filters and applies parsed values from the sheet', async () => {
  await render(<AssetFilterModal {...props} />);
  expect(
    screen.getByLabelText('Filter & Sort Assets').props.accessibilityViewIsModal
  ).toBe(true);
  await fireEvent.press(screen.getByText('Name'));
  await fireEvent.press(screen.getByText('Ascending'));
  await fireEvent.changeText(screen.getByPlaceholderText('e.g., 0.01'), '0.25');
  await fireEvent.changeText(screen.getByPlaceholderText('e.g., 1.00'), '4');
  await fireEvent.press(screen.getByText('Apply'));
  expect(props.onApply).toHaveBeenCalledWith({
    ...settings,
    sortBy: 'name',
    sortOrder: 'asc',
    balanceThreshold: 0.25,
    valueThreshold: 4,
  });
  expect(props.onClose).toHaveBeenCalledTimes(1);
});
it('resets and closes without applying the edits', async () => {
  await render(<AssetFilterModal {...props} />);
  await fireEvent.press(screen.getByText('Reset to Defaults'));
  expect(props.onReset).toHaveBeenCalledTimes(1);
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(props.onApply).not.toHaveBeenCalled();
});
