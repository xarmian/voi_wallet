// A profile's website link is chosen by the profile's owner, so it can be a
// wallet link (https://www.getvoi.app/wc?…). Opening it is the wallet's own
// doing: when the OS hands it back it must not count as a link from a dApp.
import React from 'react';
import { Linking } from 'react-native';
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
