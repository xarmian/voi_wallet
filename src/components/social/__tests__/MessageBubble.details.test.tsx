/** The details of a message show a fee only when it is known. */
import React from 'react';
import { Alert } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { fireEvent, render } from '@testing-library/react-native';
import type { Message } from '@/services/messaging/types';
import MessageBubble from '../MessageBubble';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => undefined,
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

it.each([
  ['a message sent from here', 3000, '0.003000 VOI'],
  ['a fee that another transaction paid', 0, '0.000000 VOI'],
  ['a message from a source without fees', undefined, null],
])('%s', async (_name, fee, shown) => {
  const message: Message = {
    id: 'TX1',
    threadId: 'FRIEND',
    direction: 'sent',
    content: 'hello',
    timestamp: 1_700_000_000_000,
    status: 'confirmed',
    fee,
  };
  const view = await render(<MessageBubble message={message} isOwn />);
  await fireEvent.press(view.getByText('hello'));
  expect(view.getByText('Time')).toBeTruthy();
  expect(view.queryByText('Fee') !== null).toBe(shown !== null);
  if (shown) expect(view.getByText(shown)).toBeTruthy();
  expect(view.queryAllByText(/VOI$/)).toHaveLength(shown ? 1 : 0);
});

it.each(['Copy Text', 'Copy TX ID'])(
  '%s says when it could not copy',
  async (label) => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest
      .mocked(Clipboard.setStringAsync)
      .mockRejectedValueOnce(new Error('denied'));
    const view = await render(
      <MessageBubble
        message={{
          id: 'TX1',
          threadId: 'FRIEND',
          direction: 'received',
          content: 'hello',
          timestamp: 1_700_000_000_000,
          status: 'confirmed',
        }}
        isOwn={false}
      />
    );
    await fireEvent.press(view.getByText('hello'));
    await fireEvent.press(view.getByLabelText(label));
    expect(alert.mock.calls).toEqual([
      ['Error', 'Failed to copy to clipboard'],
    ]);
    jest.restoreAllMocks();
  }
);
