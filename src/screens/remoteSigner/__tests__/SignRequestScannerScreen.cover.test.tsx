import React from 'react';
import { Alert } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { setCovered, resetCoverForTests } from '@/utils/lockCover';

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
    mockFocusEffect = callback;
    require('react').useEffect(callback, [callback]);
  },
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: jest.fn(),
    isFocused: () => mockFocused,
  }),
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
let mockFocused = true;
let mockFocusEffect: () => void;
afterEach(() => {
  mockFocused = true;
  mockOwnKeys = async () => [];
  mockDecode.mockImplementation(() => ({ txns: [] }));
  resetCoverForTests();
  jest.restoreAllMocks();
});

const mockCreateDecoder = jest.fn(() => ({}));
const mockIsURFrame = jest.fn().mockReturnValue(false);
const mockProcessFrame = jest.fn();
jest.mock('@/services/remoteSigner/animatedQR', () => ({
  AnimatedQRService: {
    createDecoder: () => mockCreateDecoder(),
    isURFrame: (...args: unknown[]) => mockIsURFrame(...args),
    processFrame: (...args: unknown[]) => mockProcessFrame(...args),
  },
}));

jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRScanner: require('@/components/remoteSigner/AnimatedQRScanner')
    .AnimatedQRScanner,
}));
const mockDecode = jest.fn(() => ({ txns: [] }));
const mockPending = jest.fn();
const mockValidate = jest.fn(() => ({ valid: true }));
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: { decodePayload: () => mockDecode() },
}));
jest.mock('@/types/remoteSigner', () => ({
  isRemoteSignerRequest: () => true,
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: (
    selector: (state: {
      validateRequest: typeof mockValidate;
      setPendingRequest: typeof mockPending;
    }) => unknown
  ) =>
    selector({ validateRequest: mockValidate, setPendingRequest: mockPending }),
}));
const mockAccounts: never[] = [];
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (
    selector: (state: { wallet: { accounts: never[] } }) => unknown
  ) => selector({ wallet: { accounts: mockAccounts } }),
}));
let mockOwnKeys: () => Promise<never[]> = async () => [];
jest.mock('@/services/wallet/ownKeyCustody', () => ({
  filterOwnKeyAccounts: () => mockOwnKeys(),
}));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));
jest.mock('@/utils/jsqrLoader', () => ({ jsQR: null }));
import SignRequestScannerScreen from '../SignRequestScannerScreen';
it('DEFECT covered renders no camera then resumes', async () => {
  setCovered(true);
  const view = await render(<SignRequestScannerScreen />);
  expect(view.queryByTestId('camera')).toBeNull();
  await act(async () => setCovered(false));
  expect(view.getByTestId('camera')).toBeTruthy();
});
it('DEFECT captured camera callback cannot start or navigate while covered and resumes after release', async () => {
  const view = await render(<SignRequestScannerScreen />);
  const scan = view.getByTestId('camera').props.onBarcodeScanned;
  await act(async () => {
    setCovered(true);
    scan({ data: 'test' });
  });
  expect(mockDecode).not.toHaveBeenCalled();
  expect(mockPending).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
  await act(async () => setCovered(false));
  await act(async () => scan({ data: 'test' }));
  expect(mockDecode).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledTimes(1);
});

describe('while another screen is focused', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => {
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    // Each scan lands outside the scanner's repeat interval.
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
  });
  const mount = async () => {
    const view = await render(<SignRequestScannerScreen />);
    return (data: string) =>
      act(async () =>
        view.getByTestId('camera').props.onBarcodeScanned({ data })
      );
  };
  const focusAgain = () =>
    act(async () => {
      mockFocused = true;
      mockFocusEffect();
    });
  const expectNothingOpened = () => {
    expect(mockPending).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  };
  const expectNextScanWorks = async (
    scan: Awaited<ReturnType<typeof mount>>
  ) => {
    mockDecode.mockImplementation(() => ({ txns: [] }));
    await focusAgain();
    await scan('next');
    expect(mockPending).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('RemoteSignerTransactionReview', {
      request: { txns: [] },
    });
  };

  it('ignores a scan, then takes the next one once focused', async () => {
    const scan = await mount();
    mockFocused = false;
    await scan('first');
    expectNothingOpened();
    expect(mockDecode).not.toHaveBeenCalled();
    await expectNextScanWorks(scan);
  });

  it('shows no alert for a code it cannot read', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockDecode.mockImplementation(() => {
      throw new Error('unreadable');
    });
    const scan = await mount();
    mockFocused = false;
    await scan('first');
    expectNothingOpened();
    expect(mockDecode).not.toHaveBeenCalled();
  });

  it('drops a scan when focus is lost during the key lookup, then takes the next one', async () => {
    let finishLookup!: () => void;
    mockOwnKeys = () =>
      new Promise((resolve) => {
        finishLookup = () => resolve([]);
      });
    const scan = await mount();
    await scan('first');
    expect(mockDecode).toHaveBeenCalledTimes(1);
    mockFocused = false;
    await act(async () => finishLookup());
    expectNothingOpened();
    mockOwnKeys = async () => [];
    await expectNextScanWorks(scan);
  });
});
