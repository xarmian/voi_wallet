import React from 'react';
import { Pressable, Text } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import ErrorStateView from '../ErrorStateView';
import ListEmptyState from '../ListEmptyState';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

it('shows the failure message and retries from the rounded alert', async () => {
  const retry = jest.fn();
  const view = await render(
    <ErrorStateView
      testID="failure"
      error={new Error('unmapped')}
      fallbackMessage="Unable to load activity"
      onRetry={retry}
    />
  );
  expect(view.getByText('Unable to load activity')).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('failure')).toHaveStyle({
    borderRadius: lightTheme.borderRadius.xl,
  });
});

it('keeps the supplied title, subtitle and action together on the empty card', async () => {
  const add = jest.fn();
  const view = await render(
    <ListEmptyState
      testID="empty"
      icon="wallet-outline"
      title="No accounts"
      subtitle="Add an account to get started."
      action={
        <Pressable onPress={add}>
          <Text>Add account</Text>
        </Pressable>
      }
    />
  );
  expect(view.getByText('No accounts')).toBeTruthy();
  expect(view.getByText('Add an account to get started.')).toBeTruthy();
  await fireEvent.press(view.getByText('Add account'));
  expect(add).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('empty')).toHaveStyle({
    borderRadius: lightTheme.borderRadius.xl,
  });
});
