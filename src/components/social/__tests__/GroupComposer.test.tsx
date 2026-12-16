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

it('keeps direct chat controls and sends trimmed text with 44 pt tap targets', async () => {
  const send = jest.fn();
  const v = await render(
    <ThemeProvider>
      <MessageInput onSend={send} isSending={false} fee={1000n} />
    </ThemeProvider>
  );
  expect(v.queryByLabelText(/Propose/)).toBeNull();
  const input = v.getByPlaceholderText('Type a message...');
  await fireEvent.changeText(input, '  Hello  ');
  await fireEvent.press(v.getByLabelText('Send message'));
  expect(send).toHaveBeenCalledWith('Hello');
  expect(input.props.value).toBe('');
  for (const label of [
    'Send message',
    'Show emoji picker',
    'Show messaging info',
  ])
    expect(v.getByLabelText(label)).toHaveStyle({
      minWidth: 44,
      minHeight: 44,
    });
});
