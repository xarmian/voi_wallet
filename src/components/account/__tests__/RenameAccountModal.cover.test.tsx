import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { closeSheets } from '@/utils/openSheets';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock(
  '@/components/common/KeyboardAwareScrollView',
  () => require('react-native').ScrollView
);
import RenameAccountModal from '../RenameAccountModal';

const cover = (next: boolean) => act(async () => setCovered(next));

beforeEach(() => resetCoverForTests());
afterEach(() => resetCoverForTests());

it('keeps a typed name across a lock, with Save out of reach while covered', async () => {
  const onConfirm = jest.fn();
  const onCancel = jest.fn();
  const view = await render(
    <RenameAccountModal
      visible
      initialName="Savings"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
  await fireEvent.changeText(
    view.getByPlaceholderText('Account name'),
    'Holiday fund'
  );

  await cover(true);
  expect(view.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(view.queryByPlaceholderText('Account name')).toBeNull();

  await cover(false);
  expect(view.getByPlaceholderText('Account name').props.value).toBe(
    'Holiday fund'
  );
  expect(onCancel).not.toHaveBeenCalled();
  expect(onConfirm).not.toHaveBeenCalled();

  await fireEvent.press(view.getByRole('button', { name: 'Save' }));
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(onConfirm).toHaveBeenCalledWith('Holiday fund');
});

it('a link cancels the rename', async () => {
  const onCancel = jest.fn();
  await render(
    <RenameAccountModal visible onConfirm={jest.fn()} onCancel={onCancel} />
  );
  await act(async () => closeSheets());
  expect(onCancel).toHaveBeenCalledTimes(1);
});
