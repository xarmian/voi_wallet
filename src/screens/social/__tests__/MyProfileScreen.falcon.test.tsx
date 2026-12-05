// My Profile copies a post-quantum address only after this device's key for
// the account is checked to derive it, as Receive does. Any other result
// copies nothing and shows the matching copy. An ed25519 address is copied
// as before, unchecked.
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import MyProfileScreen from '../MyProfileScreen';
import { verifyFalconRecord } from '@/services/wallet/falconRecordCheck';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';

let mockActiveAccount: {
  id: string;
  address: string;
  type: string;
  label?: string;
} | null;

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useAccountEnvoiName: () => ({ nameInfo: null, reload: jest.fn() }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').NETWORK_REGISTRY[0],
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/envoi/EnvoiProfileCard', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassButton', () => {
  const { Pressable, Text } = require('react-native');
  return {
    GlassButton: ({
      label,
      onPress,
    }: {
      label: string;
      onPress: () => void;
    }) => (
      <Pressable accessibilityRole="button" onPress={onPress}>
        <Text>{label}</Text>
      </Pressable>
    ),
  };
});

const check = jest.mocked(verifyFalconRecord);
const copy = jest.mocked(Clipboard.setStringAsync);
const PQ = { id: 'pq', address: 'PQ_ADDRESS', type: 'falcon', label: 'Q' };

beforeEach(() => {
  mockActiveAccount = PQ;
  check.mockReset();
  copy.mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('copies a post-quantum address once its key check passes', async () => {
  check.mockResolvedValue('ok');
  const view = await render(<MyProfileScreen />);
  await fireEvent.press(view.getByText('Copy'));
  expect(check).toHaveBeenCalledWith('pq', 'PQ_ADDRESS');
  expect(copy).toHaveBeenCalledWith('PQ_ADDRESS');
});

it.each(['mismatch', 'missing', 'unreadable', 'unavailable'] as const)(
  'a %s check copies nothing, from either copy action, and says why',
  async (result) => {
    check.mockResolvedValue(result);
    const view = await render(<MyProfileScreen />);
    await fireEvent.press(view.getByText('Copy'));
    await fireEvent.press(view.getByText('PQ_ADDRESS'));
    expect(copy).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledTimes(2);
    expect(Alert.alert).toHaveBeenCalledWith(
      "Can't copy this address",
      FALCON_RECORD_CHECK_COPY[result]
    );
  }
);

it('an ed25519 address is copied without a check', async () => {
  mockActiveAccount = { id: 's', address: 'STD_ADDRESS', type: 'standard' };
  const view = await render(<MyProfileScreen />);
  await fireEvent.press(view.getByText('Copy'));
  expect(copy).toHaveBeenCalledWith('STD_ADDRESS');
  expect(check).not.toHaveBeenCalled();
});

describe('Share', () => {
  let share: jest.SpyInstance;
  beforeEach(() => {
    const { Share } = require('react-native');
    share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'x' });
  });

  it('shares a post-quantum address once its key check passes', async () => {
    check.mockResolvedValue('ok');
    const view = await render(<MyProfileScreen />);
    await fireEvent.press(view.getByText('Share'));
    expect(check).toHaveBeenCalledWith('pq', 'PQ_ADDRESS');
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0].message).toContain('PQ_ADDRESS');
  });

  it.each(['mismatch', 'missing', 'unreadable', 'unavailable'] as const)(
    'a %s check shares nothing and says why',
    async (result) => {
      check.mockResolvedValue(result);
      const view = await render(<MyProfileScreen />);
      await fireEvent.press(view.getByText('Share'));
      expect(share).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenCalledWith(
        "Can't share this address",
        FALCON_RECORD_CHECK_COPY[result]
      );
    }
  );

  it('an ed25519 address is shared without a check', async () => {
    mockActiveAccount = { id: 's', address: 'STD_ADDRESS', type: 'standard' };
    const view = await render(<MyProfileScreen />);
    await fireEvent.press(view.getByText('Share'));
    expect(share).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
  });
});
