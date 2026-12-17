import React from 'react';
import { fireEvent, render, within } from '@testing-library/react-native';
import type { Message } from '@/services/messaging/types';
import MessageBubble from '../MessageBubble';
import MessageInput from '../MessageInput';
import { GroupSystemLine } from '../GroupSystemLine';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => undefined,
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
jest.mock('@/components/account/AccountAvatar', () => 'Avatar');
jest.mock('@/components/common/GlassSurface', () => ({
  ...jest.requireActual('@/components/common/GlassSurface'),
  GlassSurface: 'Surface',
}));

const message: Message = {
  id: 'TX1',
  threadId: 'GROUP',
  direction: 'received',
  content: 'Hello',
  timestamp: 1_700_000_000_000,
  status: 'confirmed',
};
const time = new Date(message.timestamp).toLocaleTimeString([], {
  hour: '2-digit',
  minute: '2-digit',
});

it('puts the group sender and time inside a labeled bubble beside a decorative address avatar', async () => {
  const view = await render(
    <MessageBubble
      message={message}
      isOwn={false}
      senderName="Member"
      senderAddress="ADDRESS"
    />
  );
  const bubble = view.getByRole('button', {
    name: `Member: Hello, confirmed, ${time}`,
  });
  const sender = within(bubble).getByText('Member');
  expect(sender.parent).toBe(within(bubble).getByText(time).parent);
  expect(
    view.container.queryAll((n) => n.type === 'Surface')[0].props
  ).toMatchObject({ level: 2, noBlur: true });
  const [avatar] = view.container.queryAll((n) => n.type === 'Avatar');
  expect(avatar.props).toMatchObject({
    address: 'ADDRESS',
    size: 32,
    showActiveIndicator: false,
    showRekeyIndicator: false,
    useEnvoiAvatar: false,
  });
  expect(avatar.parent?.props).toMatchObject({
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants',
  });
});

it('shows the own sender and time without an avatar and retries a failed group message', async () => {
  const retry = jest.fn();
  const failed = { ...message, direction: 'sent', status: 'failed' } as const;
  const view = await render(
    <MessageBubble message={failed} isOwn senderName="You" onRetry={retry} />
  );
  expect(view.getByText('You').parent).toBe(view.getByText(time).parent);
  expect(view.container.queryAll((n) => n.type === 'Avatar')).toHaveLength(0);
  await fireEvent.press(
    view.getByRole('button', { name: `You: Hello, failed, ${time}` })
  );
  await fireEvent.press(view.getByLabelText('Retry sending message'));
  expect(retry.mock.calls).toEqual([[failed], [failed]]);
});

it('keeps direct message time beside the status in the footer without a name', async () => {
  const view = await render(
    <MessageBubble message={{ ...message, direction: 'sent' }} isOwn />
  );
  expect(view.queryByText('You')).toBeNull();
  const footer = view.getByText(time).parent!;
  expect(footer.queryAll((n) => n.props.name === 'checkmark')).toHaveLength(1);
  expect(view.getByText('Hello').parent?.children.at(-1)).toBe(footer);
});

it('keeps the send target round and exposes disabled, enabled and busy states', async () => {
  const props = { fee: 1000n, onSend: jest.fn() };
  const view = await render(<MessageInput {...props} isSending={false} />);
  const send = () => view.getByRole('button', { name: 'Send message' });
  expect(send()).toHaveStyle({ width: 46, height: 46, borderRadius: 23 });
  expect(send().props.accessibilityState).toMatchObject({
    busy: false,
    disabled: true,
  });
  await fireEvent.changeText(
    view.getByPlaceholderText('Type a message...'),
    'Hello'
  );
  expect(send().props.accessibilityState).toMatchObject({
    busy: false,
    disabled: false,
  });
  await view.rerender(<MessageInput {...props} isSending />);
  expect(send().props.accessibilityState).toMatchObject({
    busy: true,
    disabled: true,
  });
});

it('places a system line in a glass capsule without blur', async () => {
  const view = await render(<GroupSystemLine>Member joined</GroupSystemLine>);
  expect(view.getByText('Member joined').parent?.props).toMatchObject({
    level: 1,
    noBlur: true,
  });
});
