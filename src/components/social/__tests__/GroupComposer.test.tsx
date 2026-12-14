import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { ThemeProvider } from '@/contexts/ThemeContext';
import MessageInput from '../MessageInput';
import { MAX_GROUP_TEXT_BYTES } from '@/services/messaging/groups/types';
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
it('counts remaining UTF-8 bytes above 535 and blocks sending above 635', async () => {
  const send = jest.fn();
  const v = await render(
    <ThemeProvider>
      <MessageInput
        onSend={send}
        isSending={false}
        fee={1000n}
        limit={{
          max: MAX_GROUP_TEXT_BYTES,
          measure: (s: string) => new TextEncoder().encode(s).length,
        }}
      />
    </ThemeProvider>
  );
  const input = v.getByPlaceholderText('Type a message...');
  const button = v.getByLabelText('Send message');
  const text = '😀'.repeat(133) + '雪';
  await fireEvent.changeText(input, text);
  expect(v.queryByText(/bytes left/)).toBeNull();
  await fireEvent.changeText(input, text + 'a');
  expect(v.getByText('99 bytes left')).toBeTruthy();
  await fireEvent.changeText(input, text + 'é'.repeat(50));
  expect(button).toBeEnabled();
  await fireEvent.changeText(input, text + 'é'.repeat(51));
  expect(button).toBeDisabled();
  await fireEvent.press(button);
  expect(send).not.toHaveBeenCalled();
});
