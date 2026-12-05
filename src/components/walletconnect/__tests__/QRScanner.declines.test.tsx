import React from 'react';
import { Alert } from 'react-native';
import { act, render } from '@testing-library/react-native';
import type { Arc0300AccountImportResult } from '@/utils/arc0300';
import { resetCoverForTests } from '@/utils/lockCover';

jest.mock('expo-camera', () => ({
  CameraView: (props: object) =>
    require('react').createElement(require('react-native').View, {
      ...props,
      testID: 'camera',
    }),
  Camera: {
    requestCameraPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  },
  useCameraPermissions: () => [{ granted: true }, jest.fn()],
}));
let mockFocus: (() => void) | undefined;
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (callback: () => void) => {
    mockFocus = callback;
    require('react').useEffect(callback, [callback]);
  },
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
const mockNavigate = jest.fn();
afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

const mockDeepLink = jest.fn(async () => false);
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: { getInstance: () => ({ testDeepLink: mockDeepLink }) },
}));
jest.mock('@/services/walletconnect/utils', () => ({
  isWalletConnectUri: (u: string) => u.startsWith('wc:'),
  isVoiUri: (u: string) => u.startsWith('voi:'),
}));
jest.mock('@/utils/arc0300', () => ({
  parseArc0300AccountImportUri: (u: string) =>
    u.startsWith('avm://account/import')
      ? ({} as Arc0300AccountImportResult)
      : null,
}));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));
jest.mock('@/utils/jsqrLoader', () => ({ jsQR: null }));
import QRScanner from '../QRScanner';

let alert: jest.SpyInstance<
  ReturnType<typeof Alert.alert>,
  Parameters<typeof Alert.alert>
>;

beforeEach(() => {
  mockFocus = undefined;
  mockDeepLink.mockResolvedValue(false);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

const setupScanner = async () => {
  const view = await render(<QRScanner onClose={jest.fn()} />);
  return async (data: string) => {
    await act(async () => {
      await view
        .getByTestId('camera')
        .props.onBarcodeScanned({ type: 'qr', data });
    });
  };
};

const alertsWithTitle = (title: string) =>
  alert.mock.calls.filter(([actualTitle]) => actualTitle === title);

const pressAlertButton = async (title: string, text: string) => {
  const calls = alertsWithTitle(title);
  const button = calls[calls.length - 1]?.[2]?.find(
    (item) => item.text === text
  );
  expect(button?.onPress).toEqual(expect.any(Function));
  await act(async () => {
    button?.onPress?.();
  });
};

const refocus = async () => {
  expect(mockFocus).toEqual(expect.any(Function));
  await act(async () => {
    mockFocus?.();
  });
};

it('declines ARC-0300 until the camera reads a different code', async () => {
  const scan = await setupScanner();
  const code = 'avm://account/import?x=1';
  await scan(code);
  expect(alertsWithTitle('Account Import QR Code')).toHaveLength(1);
  await pressAlertButton('Account Import QR Code', 'OK');
  await scan(code);
  expect(alertsWithTitle('Account Import QR Code')).toHaveLength(1);

  await scan(`voi://${'B'.repeat(56)}`);
  await scan(code);
  expect(alertsWithTitle('Account Import QR Code')).toHaveLength(2);
});

it('keeps a WalletConnect decline until another code, including across refocus', async () => {
  const scan = await setupScanner();
  const code = 'wc:garbage@2?x=1';
  await scan(code);
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
  expect(mockDeepLink).toHaveBeenLastCalledWith(code);
  await scan(code);
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
  await refocus();
  await scan(code);
  expect(mockDeepLink).toHaveBeenCalledTimes(1);

  await scan(`voi://${'B'.repeat(56)}`);
  expect(mockDeepLink).toHaveBeenCalledTimes(2);
  await scan(code);
  expect(mockDeepLink).toHaveBeenCalledTimes(3);
  expect(mockDeepLink).toHaveBeenLastCalledWith(code);
});

it('keeps an ARC-0090 decline across refocus', async () => {
  const scan = await setupScanner();
  const code = `voi://${'A'.repeat(56)}?amount=1000`;
  await scan(code);
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
  await refocus();
  await scan(code);
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
});

it('does not reopen URL Detected after Try Again on the same code', async () => {
  const scan = await setupScanner();
  await scan('https://example.com/x');
  expect(alertsWithTitle('URL Detected')).toHaveLength(1);
  await pressAlertButton('URL Detected', 'Try Again');
  await scan('https://example.com/x');
  expect(alertsWithTitle('URL Detected')).toHaveLength(1);
});

it('does not reopen QR Code Error for the same unsupported format', async () => {
  const scan = await setupScanner();
  await scan('hello world');
  expect(alertsWithTitle('QR Code Error')).toHaveLength(1);
  await pressAlertButton('QR Code Error', 'Try Again');
  await scan('hello world');
  expect(alertsWithTitle('QR Code Error')).toHaveLength(1);
});

it('declines empty data after trimming whitespace', async () => {
  const scan = await setupScanner();
  await scan('   ');
  expect(alertsWithTitle('QR Code Error')).toHaveLength(1);
  await pressAlertButton('QR Code Error', 'Try Again');
  await scan('');
  expect(alertsWithTitle('QR Code Error')).toHaveLength(1);
});

it('still scans a different code after a WalletConnect decline and refocus', async () => {
  const scan = await setupScanner();
  await scan('wc:garbage@2?x=1');
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
  await refocus();
  const other = `voi://${'B'.repeat(56)}`;
  await scan(other);
  expect(mockDeepLink).toHaveBeenCalledTimes(2);
  expect(mockDeepLink).toHaveBeenLastCalledWith(other);
});
