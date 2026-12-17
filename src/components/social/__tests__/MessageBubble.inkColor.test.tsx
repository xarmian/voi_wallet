/**
 * An own message sits on the theme's primary colour, so its text, timestamp
 * and status icon use the colour chosen to be readable on it. A failed own
 * message sits on the error colour and uses the ink chosen for that fill.
 */
import React from 'react';
import { processColor, StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import { lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';
import type { Message } from '@/services/messaging/types';
import MessageBubble from '../MessageBubble';

const withButtonText = (buttonText: string) => ({
  ...lightTheme,
  colors: { ...lightTheme.colors, buttonText },
});

let mockTheme = lightTheme;

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => undefined,
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const TIMESTAMP = 1_700_000_000_000;
const TIME = new Date(TIMESTAMP).toLocaleTimeString([], {
  hour: '2-digit',
  minute: '2-digit',
});

const message = (status: Message['status']): Message => ({
  id: 'TX1',
  threadId: 'FRIEND',
  direction: 'sent',
  content: 'hello',
  timestamp: TIMESTAMP,
  status,
  fee: 1000,
});

const renderOwn = async (status: Message['status']) => {
  const view = await render(
    <MessageBubble message={message(status)} isOwn={true} />
  );
  const textColor = (text: string) =>
    StyleSheet.flatten(view.getByText(text).props.style).color;
  const drawn = (type: string) =>
    view.container.queryAll((node) => node.type === type);
  return { textColor, drawn };
};

it('uses the button label colour on an own message', async () => {
  mockTheme = withButtonText('#0A0A0F');
  const { textColor, drawn } = await renderOwn('confirmed');

  expect(textColor('hello')).toBe('#0A0A0F');
  expect(processColor(textColor(TIME))).toBe(
    processColor('rgba(10, 10, 15, 0.7)')
  );
  expect(drawn('Ionicons').map((icon) => icon.props.name)).toEqual([
    'checkmark',
  ]);
  expect(processColor(drawn('Ionicons')[0].props.color)).toBe(
    processColor('rgba(10, 10, 15, 0.7)')
  );
});

it('uses the button label colour on the spinner of a pending message', async () => {
  mockTheme = withButtonText('#0A0A0F');
  const { drawn } = await renderOwn('pending');

  const [spinner] = drawn('ActivityIndicator');
  expect(processColor(spinner.props.color)).toBe(
    processColor('rgba(10, 10, 15, 0.7)')
  );
});

it('uses the error ink on a failed message, which sits on the error colour', async () => {
  mockTheme = FILL_INK_THEME;
  const { onError, error } = FILL_INK_THEME.colors;
  const { textColor, drawn } = await renderOwn('failed');

  expect(textColor('hello')).toBe(onError);
  expect(textColor(TIME)).toBe(onError);
  expect(textColor('Failed to send. Tap to retry.')).toBe(onError);
  // The retry icon is beside the bubble, so it keeps the error colour.
  expect(
    drawn('Ionicons').map((icon) => [icon.props.name, icon.props.color])
  ).toEqual([
    ['refresh', error],
    ['alert-circle', onError],
  ]);
});

it('draws an own message in white when the label colour is white', async () => {
  mockTheme = lightTheme;
  const { textColor, drawn } = await renderOwn('confirmed');

  expect(processColor(textColor('hello'))).toBe(processColor('white'));
  expect(processColor(textColor(TIME))).toBe(
    processColor('rgba(255,255,255,0.7)')
  );
  expect(processColor(drawn('Ionicons')[0].props.color)).toBe(
    processColor('rgba(255,255,255,0.7)')
  );
});
