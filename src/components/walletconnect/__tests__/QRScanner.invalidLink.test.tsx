import React from 'react';
import { Alert } from 'react-native';
import { act, render } from '@testing-library/react-native';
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
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (callback: () => void) => {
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
  isWalletConnectUri: () => false,
  isVoiUri: () => false,
}));
jest.mock('@/utils/arc0300', () => ({
  parseArc0300AccountImportUri: () => null,
}));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));
jest.mock('@/utils/jsqrLoader', () => ({ jsQR: null }));
import QRScanner from '../QRScanner';

it('after a rejected ARC-0090 scan, adds no alert, ignores the same code, and scans a different one', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const bad = `voi://${'A'.repeat(56)}?amount=1000`;
  const other = `voi://${'B'.repeat(56)}?amount=5`;
  const view = await render(<QRScanner onClose={jest.fn()} />);
  const scan = async (data: string) => {
    await act(async () => {
      await view
        .getByTestId('camera')
        .props.onBarcodeScanned({ type: 'qr', data });
    });
  };

  await scan(bad);
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
  expect(mockDeepLink).toHaveBeenNthCalledWith(1, bad);
  expect(alert).not.toHaveBeenCalled();

  // The camera is still on the same code once the service's alert is
  // dismissed: it must not be handled (and alerted) again.
  await scan(bad);
  await scan(`  ${bad} `);
  expect(mockDeepLink).toHaveBeenCalledTimes(1);

  // A different code is scanned normally.
  await scan(other);
  expect(mockDeepLink).toHaveBeenCalledTimes(2);
  expect(mockDeepLink).toHaveBeenNthCalledWith(2, other);

  // Once another code has been read, the first one is handled again.
  await scan(bad);
  expect(mockDeepLink).toHaveBeenCalledTimes(3);
  expect(mockDeepLink).toHaveBeenNthCalledWith(3, bad);
  expect(alert).not.toHaveBeenCalled();
});

it('routes a legacy payment once without success or close callbacks', async () => {
  const uri =
    'voi://send?to=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ&amount=1000';
  mockDeepLink.mockResolvedValueOnce(true);
  const onSuccess = jest.fn();
  const onClose = jest.fn();
  const view = await render(
    <QRScanner onSuccess={onSuccess} onClose={onClose} />
  );
  await act(async () =>
    view.getByTestId('camera').props.onBarcodeScanned({ type: 'qr', data: uri })
  );
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
  expect(mockDeepLink).toHaveBeenCalledWith(uri);
  expect(onSuccess).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
