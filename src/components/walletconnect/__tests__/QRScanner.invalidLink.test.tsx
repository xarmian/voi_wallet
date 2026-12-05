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

it('does not alert and rearms after a malformed ARC-0090 scan returns false', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const uri = `voi://${'A'.repeat(56)}?amount=1000`;
  const view = await render(<QRScanner onClose={jest.fn()} />);

  await act(async () => {
    await view
      .getByTestId('camera')
      .props.onBarcodeScanned({ type: 'qr', data: uri });
  });
  expect(mockDeepLink).toHaveBeenCalledTimes(1);
  expect(mockDeepLink).toHaveBeenNthCalledWith(1, uri);
  expect(alert).not.toHaveBeenCalled();

  await act(async () => {
    await view
      .getByTestId('camera')
      .props.onBarcodeScanned({ type: 'qr', data: uri });
  });
  expect(mockDeepLink).toHaveBeenCalledTimes(2);
  expect(mockDeepLink).toHaveBeenNthCalledWith(2, uri);
  expect(alert).not.toHaveBeenCalled();
});
