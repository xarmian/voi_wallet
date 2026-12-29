import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';

let mockModalVisible: boolean;
jest.mock('react-native', () => {
  const native = jest.requireActual('react-native');
  const descriptors = Object.getOwnPropertyDescriptors(native);
  descriptors.Modal = {
    configurable: true,
    enumerable: true,
    value: (props: React.ComponentProps<typeof native.Modal>) => {
      mockModalVisible = props.visible;
      const { ShownModal } = require('@/__tests__/fixtures/ShownModal');
      return <ShownModal {...props} native={native.Modal} />;
    },
  };
  return Object.defineProperties({}, descriptors);
});

let mockCovered = false;
jest.mock('@/hooks/useCoverPaused', () => ({
  useCoverPaused: () => mockCovered,
}));
let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@expo/vector-icons', () => ({
  Ionicons: ({ name }: { name: string }) =>
    require('react').createElement(require('react-native').Text, null, name),
}));
jest.mock(
  '@/components/common/KeyboardAwareScrollView',
  () => require('react-native').ScrollView
);
import DeleteAccountModal from '../DeleteAccountModal';
const confirm = jest.fn();
const cancel = jest.fn();
const element = () => (
  <DeleteAccountModal
    accountName="Fixture"
    onConfirm={confirm}
    onCancel={cancel}
  />
);
beforeEach(() => {
  mockCovered = false;
  mockTheme = lightTheme;
});
it('DEFECT: hides the Modal while covered and shows it on uncover', async () => {
  const view = await render(element());
  expect(mockModalVisible).toBe(true);
  mockCovered = true;
  await view.rerender(element());
  expect(mockModalVisible).toBe(false);
  mockCovered = false;
  await view.rerender(element());
  expect(mockModalVisible).toBe(true);
});
it('DEFECT: confirmation is unreachable while covered and works uncovered', async () => {
  const view = await render(element());
  await fireEvent.changeText(
    view.getByLabelText('Type DELETE to confirm account deletion'),
    'DELETE'
  );
  mockCovered = true;
  await view.rerender(element());
  expect(view.queryByRole('button', { name: 'Delete account' })).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
  mockCovered = false;
  await view.rerender(element());
  await fireEvent.changeText(
    view.getByLabelText('Type DELETE to confirm account deletion'),
    'DELETE'
  );
  await fireEvent.press(view.getByRole('button', { name: 'Delete account' }));
  expect(confirm).toHaveBeenCalledTimes(1);
});
it('DEFECT: typed deletion confirmation is cleared across cover', async () => {
  const view = await render(element());
  await fireEvent.changeText(
    view.getByLabelText('Type DELETE to confirm account deletion'),
    'DELETE'
  );
  expect(
    view.getByLabelText('Type DELETE to confirm account deletion').props.value
  ).toBe('DELETE');
  mockCovered = true;
  await view.rerender(element());
  mockCovered = false;
  await view.rerender(element());
  expect(
    view.getByLabelText('Type DELETE to confirm account deletion').props.value
  ).toBe('');
  await fireEvent.press(view.getByRole('button', { name: 'Delete account' }));
  expect(confirm).not.toHaveBeenCalled();
  await fireEvent.changeText(
    view.getByLabelText('Type DELETE to confirm account deletion'),
    'DELETE'
  );
  await fireEvent.press(view.getByRole('button', { name: 'Delete account' }));
  expect(confirm).toHaveBeenCalledTimes(1);
});
it('draws the delete label in the ink for the error fill', async () => {
  mockTheme = FILL_INK_THEME;
  const view = await render(element());
  const button = view.getByRole('button', { name: 'Delete account' });
  const [label] = button.queryAll((node) => node.type === 'Text');

  expect(StyleSheet.flatten(button.props.style).backgroundColor).toBe(
    FILL_INK_THEME.colors.error
  );
  expect(StyleSheet.flatten(label.props.style).color).toBe(
    FILL_INK_THEME.colors.onError
  );
});

it('keeps Cancel first and deletion gated and red in the glass dialog', async () => {
  const view = await render(element());
  const [safe, destructive] = view.getAllByRole('button');
  expect(safe.props.accessibilityLabel).toBe('Cancel account deletion');
  expect(destructive.props.accessibilityLabel).toBe('Delete account');
  expect(view.getByText('Cancel')).toBeVisible();
  expect(view.getAllByText('Delete account')).toHaveLength(2);
  await fireEvent.press(destructive);
  expect(confirm).not.toHaveBeenCalled();
  await fireEvent.press(safe);
  expect(cancel).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(
    view.getByLabelText('Type DELETE to confirm account deletion'),
    'DELETE'
  );
  const enabled = view.getByRole('button', { name: 'Delete account' });
  expect(StyleSheet.flatten(enabled.props.style).backgroundColor).toBe(
    lightTheme.colors.error
  );
  await fireEvent.press(enabled);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(
    StyleSheet.flatten(view.getByRole('header').parent!.props.style)
  ).toMatchObject({
    borderColor: lightTheme.glassLevels[3].border,
    backgroundColor: lightTheme.colors.modalBackground,
  });
});

it('dims Delete until the confirmation matches', async () => {
  const view = await render(element());
  const deleteStyle = () =>
    StyleSheet.flatten(
      view.getByRole('button', { name: 'Delete account' }).props.style
    );
  expect(deleteStyle().opacity).toBe(0.5);
  await fireEvent.changeText(
    view.getByLabelText('Type DELETE to confirm account deletion'),
    'DELETE'
  );
  expect(deleteStyle().opacity ?? 1).toBe(1);
  expect(deleteStyle().backgroundColor).toBe(lightTheme.colors.error);
});
