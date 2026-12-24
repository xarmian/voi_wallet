import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@/contexts/ThemeContext';
import MessageInput from '../MessageInput';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

function composer(onSend = jest.fn()) {
  return render(
    <ThemeProvider>
      <MessageInput
        onSend={onSend}
        isSending={false}
        fee={1000n}
        feeFor={(text) =>
          new TextEncoder().encode(text).length >= 420 ? 1001n : 1000n
        }
      />
    </ThemeProvider>
  );
}

it('switches the fee notice when the draft reaches 420 bytes', async () => {
  const view = await composer();
  const input = view.getByPlaceholderText('Type a message...');
  await fireEvent.changeText(input, 'hi');
  expect(view.getByText('Each message costs 0.001 VOI')).toBeTruthy();
  await fireEvent.changeText(input, 'é'.repeat(210));
  expect(view.getByText('This message costs 0.001001 VOI')).toBeTruthy();
  await fireEvent.changeText(input, '');
  expect(view.getByText('Each message costs 0.001 VOI')).toBeTruthy();
});

it('counts remaining UTF-8 bytes only below 100', async () => {
  const view = await composer();
  const input = view.getByPlaceholderText('Type a message...');
  expect(input.props.maxLength).toBe(900);
  await fireEvent.changeText(input, 'é'.repeat(375));
  expect(view.queryByText(/bytes left/)).toBeNull();
  await fireEvent.changeText(input, 'é'.repeat(380));
  expect(view.getByText('90 bytes left')).toBeTruthy();
  await fireEvent.changeText(input, 'é'.repeat(424) + 'x');
  expect(view.getByText('1 byte left')).toBeTruthy();
});

it('allows 850 bytes and disables Send for longer multibyte drafts', async () => {
  const send = jest.fn();
  const view = await composer(send);
  const input = view.getByPlaceholderText('Type a message...');
  const button = view.getByLabelText('Send message');
  await fireEvent.changeText(input, 'é'.repeat(425));
  expect(button).toBeEnabled();
  await fireEvent.changeText(input, 'é'.repeat(426));
  expect(button).toBeDisabled();
  await fireEvent.press(button);
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ['gives the text back when no message was made of it', false, 'hi there'],
  ['keeps the composer empty once the chat has the message', undefined, ''],
])('%s', async (_, result, text) => {
  const view = await composer(jest.fn().mockResolvedValue(result));
  const input = view.getByPlaceholderText('Type a message...');
  await fireEvent.changeText(input, 'hi there');
  await fireEvent.press(view.getByLabelText('Send message'));
  await waitFor(() => expect(input.props.value).toBe(text));
});
