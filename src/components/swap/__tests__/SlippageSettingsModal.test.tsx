import React from 'react';
import { KeyboardAvoidingView, Platform, View } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: Object.assign(() => ({}), { getState: () => ({}) }),
}));

import { SlippageSettingsModal } from '../SlippageSettingsModal';

const storageKey = '@voi_wallet_slippage_tolerance';

async function renderModal() {
  const onSave = jest.fn();
  const view = await render(
    <SlippageSettingsModal
      visible
      currentSlippage={3}
      onClose={jest.fn()}
      onSave={onSave}
    />
  );
  const input = view.getByPlaceholderText('0.0');
  const save = () => view.getByRole('button', { name: 'Save Settings' });
  return { view, input, save, onSave };
}

it('keeps the Custom field inside a keyboard-avoiding view', async () => {
  const avoiding = jest
    .spyOn(KeyboardAvoidingView.prototype, 'render')
    .mockImplementation(function (this: KeyboardAvoidingView) {
      return <View testID="keyboard-view">{this.props.children}</View>;
    });
  try {
    for (const [os, behavior] of [
      ['ios', 'padding'],
      ['android', 'height'],
    ] as const) {
      jest.replaceProperty(Platform, 'OS', os);
      const { view, input } = await renderModal();
      expect(avoiding.mock.contexts.at(-1)).toMatchObject({
        props: { behavior, style: { flex: 1 } },
      });
      expect(view.getByTestId('keyboard-view')).toContainElement(input);
      await view.unmount();
    }
  } finally {
    jest.restoreAllMocks();
  }
});

it('displays and saves a comma decimal as the same percentage', async () => {
  const { input, save, onSave } = await renderModal();
  await fireEvent.changeText(input, '0,5');
  expect(input).toHaveDisplayValue('0.5');

  await fireEvent.press(save());
  expect(onSave).toHaveBeenCalledWith(0.5);
  expect(AsyncStorage.setItem).toHaveBeenCalledWith(storageKey, '0.5');
});

it('blocks saving above 50% and allows saving exactly 50%', async () => {
  const { view, input, save, onSave } = await renderModal();
  await fireEvent.changeText(input, '5');
  await fireEvent.changeText(input, '51');
  expect(view.getByText('Slippage tolerance can be at most 50%')).toBeTruthy();
  expect(save()).toBeDisabled();
  await fireEvent.press(save());
  expect(onSave).not.toHaveBeenCalled();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();

  await fireEvent.changeText(input, '50');
  expect(save()).toBeEnabled();
  await fireEvent.press(save());
  expect(onSave).toHaveBeenCalledWith(50);
  expect(AsyncStorage.setItem).toHaveBeenCalledWith(storageKey, '50');
});

it('disables saving after clearing the field until a preset is chosen', async () => {
  const { view, input, save, onSave } = await renderModal();
  await fireEvent.changeText(input, '2');
  await fireEvent.changeText(input, '');
  expect(save()).toBeDisabled();

  await fireEvent.press(view.getByText('1%'));
  expect(save()).toBeEnabled();
  await fireEvent.press(save());
  expect(onSave).toHaveBeenCalledWith(1);
  expect(AsyncStorage.setItem).toHaveBeenCalledWith(storageKey, '1');
});
