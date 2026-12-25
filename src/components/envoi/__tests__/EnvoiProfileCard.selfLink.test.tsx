// A profile's website link is chosen by the profile's owner, so it can be a
// wallet link (https://www.getvoi.app/wc?…). Opening it is the wallet's own
// doing: when the OS hands it back it must not count as a link from a dApp.
import React from 'react';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { Alert, Linking } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { fireEvent, render } from '@testing-library/react-native';
import EnvoiProfileCard from '../EnvoiProfileCard';
import {
  arrivedByLink,
  clearLinkMarks,
  noteOsLink,
} from '@/services/walletconnect/returnToDapp';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: { accounts: [] } }),
}));
jest.mock('@/hooks/useThemedStyles', () => {
  const { lightTheme } = require('@/constants/themes');
  return {
    useThemedStyles: (create: (theme: unknown) => unknown) =>
      create(lightTheme),
    useThemeColors: () => lightTheme.colors,
  };
});
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));

const ADDRESS = 'STDADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const WAKE_LINK = 'https://www.getvoi.app/wc?requestId=1&sessionTopic=sessiona';
const requestRef = {
  version: 2 as const,
  kind: 'request' as const,
  topic: 'sessiona',
  id: 1,
};

beforeEach(() => clearLinkMarks());
afterEach(() => {
  clearLinkMarks();
  jest.restoreAllMocks();
});

it('a wallet link in a profile, opened and handed back by the OS, marks nothing', async () => {
  // The OS hands the link straight back through the url event, which notes it.
  const openURL = jest
    .spyOn(Linking, 'openURL')
    .mockImplementation(async (url: string) => {
      noteOsLink(url);
    });
  const view = await render(
    <EnvoiProfileCard
      address={ADDRESS}
      envoiProfile={{
        name: 'someone.voi',
        address: ADDRESS,
        socialLinks: { url: WAKE_LINK },
      }}
    />
  );
  await fireEvent.press(view.getByLabelText('Open url link'));
  expect(openURL).toHaveBeenCalledTimes(1);
  expect(openURL).toHaveBeenCalledWith(WAKE_LINK);
  expect(arrivedByLink(requestRef)).toBe(false);
});

it('says when a profile link could not be opened', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no app'));
  const view = await render(
    <EnvoiProfileCard
      address={ADDRESS}
      envoiProfile={{
        name: 'someone.voi',
        address: ADDRESS,
        socialLinks: { url: 'https://example.org' },
      }}
    />
  );
  await fireEvent.press(view.getByLabelText('Open url link'));
  expect(alert.mock.calls).toEqual([['Error', 'Unable to open this link.']]);
});

it('keeps the Envoi profile and short address for an ordinary recipient', async () => {
  const address = makeAddress(1);
  const view = await render(
    <EnvoiProfileCard
      address={address}
      name="Saved name"
      envoiProfile={{ name: 'someone.voi', address, bio: 'Hello' }}
    />
  );
  expect(
    view.getByText(`${address.slice(0, 6)}...${address.slice(-4)}`)
  ).toBeTruthy();
  expect(view.getByText('Sending to')).toBeTruthy();
  expect(view.getByText('someone.voi')).toBeTruthy();
  expect(view.getByText('Hello')).toBeTruthy();
  expect(view.queryByText('Group')).toBeNull();
});

it('shows the group name and tag in place of an Envoi identity', async () => {
  const address = makeAddress(2);
  const view = await render(
    <EnvoiProfileCard
      address={address}
      group={{ name: 'Trip fund' }}
      envoiProfile={{ name: 'someone.voi', address }}
    />
  );
  expect(view.getByText('Trip fund')).toBeTruthy();
  expect(view.getByText('Group')).toBeTruthy();
  expect(view.queryByText('someone.voi')).toBeNull();
  await fireEvent.press(
    view.getByText(`${address.slice(0, 6)}...${address.slice(-4)}`)
  );
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(address);
});
