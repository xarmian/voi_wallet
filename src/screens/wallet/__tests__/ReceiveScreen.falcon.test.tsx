// Receive for a post-quantum account: the address, its QR code and the copy
// and share actions appear only after this device's key for the record is
// checked to derive that address. Every other result blocks Receive with its
// own copy; an ed25519 account is never checked.
import React from 'react';
import { Share } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import ReceiveScreen from '../ReceiveScreen';
import { verifyFalconRecord } from '@/services/wallet/falconRecordCheck';
import type { FalconRecordCheck } from '@/services/wallet/falconRecordCheck';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';

let mockActiveAccount: { id: string; address: string; type: string } | null;
let mockBalanceLoading = false;

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('@/hooks/useBalanceAutoRefresh', () => ({
  useBalanceAutoRefresh: jest.fn(),
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useAppMode: () => 'wallet',
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useActiveAccountBalance: () => ({
    balance: null,
    isLoading: mockBalanceLoading,
  }),
}));
// The header's network badge reads the active network.
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('react-native-qrcode-svg', () => {
  const { Text } = require('react-native');
  return function MockQRCode({ value }: { value: string }) {
    return <Text>{`qr:${value}`}</Text>;
  };
});
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: undefined }),
  useNavigation: () => ({
    goBack: jest.fn(),
    navigate: jest.fn(),
    dispatch: jest.fn(),
  }),
  CommonActions: { navigate: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => {
  const { Pressable, View } = require('react-native');
  return {
    GlassCard: ({
      children,
      onPress,
    }: {
      children: React.ReactNode;
      onPress?: () => void;
    }) =>
      onPress ? (
        <Pressable onPress={onPress}>{children}</Pressable>
      ) : (
        <View>{children}</View>
      ),
  };
});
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
const PQ = { id: 'pq', address: 'PQ_ADDRESS', type: 'falcon' };
const STANDARD = { id: 'std', address: 'STD_ADDRESS', type: 'standard' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => {
  mockActiveAccount = PQ;
  mockBalanceLoading = false;
  check.mockReset();
  jest.spyOn(Share, 'share').mockResolvedValue({
    action: 'sharedAction',
    activityType: undefined,
  });
});

afterEach(() => jest.restoreAllMocks());

it('a post-quantum account shows a spinner, not its address, while the check runs', async () => {
  const pending = deferred<FalconRecordCheck>();
  check.mockReturnValue(pending.promise);
  const view = await render(<ReceiveScreen />);

  expect(view.getByText("Checking this account's key…")).toBeTruthy();
  expect(view.queryByText('qr:PQ_ADDRESS')).toBeNull();
  expect(view.queryByText('PQ_ADDRESS')).toBeNull();
  expect(view.queryByText('Copy Address')).toBeNull();
  expect(view.queryByText('Share Address')).toBeNull();
  expect(check).toHaveBeenCalledWith('pq', 'PQ_ADDRESS');

  await act(async () => pending.resolve('ok'));
  expect(view.getByText('qr:PQ_ADDRESS')).toBeTruthy();
  expect(view.getByText('PQ_ADDRESS')).toBeTruthy();
  expect(view.queryByText("Checking this account's key…")).toBeNull();
});

it('a passed check lets the address be copied and shared', async () => {
  check.mockResolvedValue('ok');
  const view = await render(<ReceiveScreen />);
  await fireEvent.press(await view.findByText('Copy Address'));
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('PQ_ADDRESS');
  await fireEvent.press(view.getByText('Share Address'));
  expect(Share.share).toHaveBeenCalledTimes(1);
});

it.each(['mismatch', 'missing', 'unreadable', 'unavailable'] as const)(
  'a %s record check blocks the QR code, copy and share with its copy',
  async (result) => {
    check.mockResolvedValue(result);
    const view = await render(<ReceiveScreen />);
    expect(
      await view.findByText(FALCON_RECORD_CHECK_COPY[result])
    ).toBeTruthy();
    expect(view.queryByText('qr:PQ_ADDRESS')).toBeNull();
    expect(view.queryByText('PQ_ADDRESS')).toBeNull();
    expect(view.queryByText('Copy Address')).toBeNull();
    expect(view.queryByText('Share Address')).toBeNull();
    expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
    expect(Share.share).not.toHaveBeenCalled();
  }
);

it('a check that throws blocks Receive as unreadable', async () => {
  check.mockRejectedValue(new Error('wallet unreadable'));
  const view = await render(<ReceiveScreen />);
  expect(
    await view.findByText(FALCON_RECORD_CHECK_COPY.unreadable)
  ).toBeTruthy();
  expect(view.queryByText('qr:PQ_ADDRESS')).toBeNull();
});

it('a balance still loading neither unlocks nor holds back the address', async () => {
  mockBalanceLoading = true;
  const pending = deferred<FalconRecordCheck>();
  check.mockReturnValue(pending.promise);
  const view = await render(<ReceiveScreen />);
  expect(view.getByText("Checking this account's key…")).toBeTruthy();
  expect(view.queryByText('PQ_ADDRESS')).toBeNull();
  expect(view.queryByText('Copy Address')).toBeNull();

  await act(async () => pending.resolve('ok'));
  expect(view.getByText('PQ_ADDRESS')).toBeTruthy();
});

it('an ed25519 account shows its address at once and is never checked', async () => {
  mockActiveAccount = STANDARD;
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('qr:STD_ADDRESS')).toBeTruthy();
  expect(view.getByText('Copy Address')).toBeTruthy();
  expect(check).not.toHaveBeenCalled();
});

it('a result for one account never unlocks another', async () => {
  const first = deferred<FalconRecordCheck>();
  check.mockReturnValueOnce(first.promise);
  check.mockReturnValueOnce(new Promise(() => {}));
  const view = await render(<ReceiveScreen />);
  mockActiveAccount = { id: 'pq2', address: 'PQ2_ADDRESS', type: 'falcon' };
  await view.rerender(<ReceiveScreen />);
  await act(async () => first.resolve('ok'));
  expect(view.queryByText('qr:PQ2_ADDRESS')).toBeNull();
  expect(view.getByText("Checking this account's key…")).toBeTruthy();
  expect(check).toHaveBeenLastCalledWith('pq2', 'PQ2_ADDRESS');
});

it('uses the active address for the QR code, both copy targets and Share', async () => {
  mockActiveAccount = STANDARD;
  const view = await render(<ReceiveScreen />);
  expect(view.getByText('qr:STD_ADDRESS')).toBeTruthy();
  const address = view.getByLabelText('Your address, STD_ADDRESS');
  expect(address.props.accessibilityHint).toBe(
    'Copies the address to the clipboard'
  );
  await fireEvent.press(view.getByText('Tap to copy'));
  await fireEvent.press(view.getByText('Copy Address'));
  expect(jest.mocked(Clipboard.setStringAsync).mock.calls).toEqual([
    ['STD_ADDRESS'],
    ['STD_ADDRESS'],
  ]);
  await fireEvent.press(view.getByText('Share Address'));
  expect(Share.share).toHaveBeenCalledWith({
    message: 'My wallet address on Voi Network: STD_ADDRESS',
    title: 'Voi Network Address',
  });
});
