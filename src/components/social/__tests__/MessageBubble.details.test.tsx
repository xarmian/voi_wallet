/** The details of a message show a fee only when it is known. */
import React from 'react';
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
