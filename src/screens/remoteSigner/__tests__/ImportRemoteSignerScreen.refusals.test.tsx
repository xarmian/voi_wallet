/**
 * A pairing code the screen refuses gives one alert, not one for every time the
 * camera reads it. Once that is closed, the right code shows the preview.
 */
import React from 'react';
import { Alert, Platform, type AlertButton } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AnimatedQRService } from '@/services/remoteSigner/animatedQR';
import { getFromClipboard } from '@/utils/clipboard';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import ImportRemoteSignerScreen from '../ImportRemoteSignerScreen';

let mockCameraMounts = 0;
jest.mock('expo-camera', () => ({
  CameraView: (props: object) => {
    const React = require('react');
    React.useEffect(() => {
      mockCameraMounts += 1;
    }, []);
    return React.createElement(require('react-native').View, {
      ...props,
      testID: 'camera',
    });
  },
  useCameraPermissions: () => [{ granted: true }, jest.fn()],
}));
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (callback: () => void) => {
    require('react').useEffect(callback, [callback]);
  },
  useNavigation: () => ({ goBack: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}));
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRScanner: jest.requireActual(
    '@/components/remoteSigner/AnimatedQRScanner'
  ).AnimatedQRScanner,
}));
// Stands in for the signature check: only a pairing marked good passes it.
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: {
    verifyPairing: (parsed: { good?: boolean }) =>
      parsed.good
        ? {
            status: 'v2-verified',
            pairing: {
              dev: 'signer-1',
              name: 'Signer',
              accounts: [{ addr: 'ADDRESS-1' }],
            },
          }
        : { status: 'rejected', reason: 'bad signature' },
  },
  AnimatedQRService: jest.requireActual('@/services/remoteSigner/animatedQR')
    .AnimatedQRService,
  isUrEncodedFrame: (data: string) => data.toLowerCase().startsWith('ur:'),
  mapVerifiedPairingToImportRequests: jest.fn(),
}));
jest.mock('@/store/walletStore', () => ({ useWalletStore: () => jest.fn() }));
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: () => jest.fn(),
}));
jest.mock('@/utils/jsqrLoader', () => ({ jsQR: null }));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));

const LONG = 'x'.repeat(3000);
const animated = (text: string) => AnimatedQRService.encode(text).frames;
const RIGHT = JSON.stringify({ good: true });
const REJECTED = JSON.stringify({ good: false });
const PREVIEW = 'Verified pairing';

let shown: {
  title?: string | null;
  message?: string | null;
  buttons: AlertButton[];
  dismiss?: () => void;
}[];
const pressOk = () =>
  act(async () => shown.at(-1)!.buttons.at(-1)!.onPress?.());

let now = 0;
beforeEach(() => {
  now = 1_000_000;
  mockCameraMounts = 0;
  shown = [];
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(Alert, 'alert')
    .mockImplementation((title, message, buttons, options) => {
      shown.push({
        title,
        message,
        // Without buttons, the phone puts an OK there that calls nothing.
        buttons: buttons ?? [{ text: 'OK' }],
        dismiss: options?.onDismiss,
      });
    });
});
afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

const open = async () => {
  const view = await render(<ImportRemoteSignerScreen />);
  const scan = async (...codes: string[]) => {
    for (const data of codes) {
      now += 200;
      await act(async () =>
        view.getByTestId('camera').props.onBarcodeScanned({ data })
      );
    }
  };
  return { view, scan };
};

describe.each([
  [
    'a pairing that was rejected',
    {
      title: 'Pairing Rejected',
      message:
        'This pairing could not be verified and was blocked.\n\nReason: bad signature',
    },
    [REJECTED],
  ],
  [
    'a code of another app',
    {
      title: 'Invalid QR Code',
      message:
        'Could not read the QR code. Make sure you are scanning an air-gapped signer pairing QR code.',
    },
    ['https://example.com'],
  ],
  ['a code that cannot be decoded', { title: 'Scan Error' }, ['ur:bytes/zz']],
  [
    'an animated pairing that was rejected',
    { title: 'Pairing Rejected' },
    animated(JSON.stringify({ x: LONG })),
  ],
])('after %s', (_name, alert, wrong) => {
  it('shows one alert, waits until it is closed, and then previews the right one', async () => {
    const { view, scan } = await open();
    await scan(...wrong, ...wrong, ...wrong);
    expect(shown).toMatchObject([alert]);
    await scan(RIGHT);
    expect(view.queryByText(PREVIEW)).toBeNull();

    await pressOk();
    await scan(...wrong, ...wrong);
    expect(shown).toHaveLength(1);
    // The camera was never started again.
    expect(mockCameraMounts).toBe(1);

    await scan(RIGHT);
    expect(view.getByText(PREVIEW)).toBeTruthy();
    expect(shown).toHaveLength(1);
  });
});

it('previews an animated pairing after an animated one that was rejected', async () => {
  const { view, scan } = await open();
  await scan(...animated(JSON.stringify({ x: LONG })));
  await pressOk();
  const right = animated(JSON.stringify({ good: true, x: LONG }));
  // The frames after these only repeat; the preview has replaced the camera.
  const { total } = AnimatedQRService.getSequenceInfo(right[0])!;
  await scan(...right.slice(0, total));
  expect(shown).toHaveLength(1);
  expect(view.getByText(PREVIEW)).toBeTruthy();
});

it('reads on when the phone closes the alert without a button', async () => {
  const { view, scan } = await open();
  await scan(REJECTED);
  await act(async () => shown[0].dismiss?.());
  await scan(REJECTED);
  expect(shown).toHaveLength(1);
  await scan(RIGHT);
  expect(view.getByText(PREVIEW)).toBeTruthy();
});

it('shows no second alert for a code still in view after an unlock', async () => {
  const { view, scan } = await open();
  await scan(REJECTED);
  await act(async () => setCovered(true));
  await act(async () => setCovered(false));
  await scan(REJECTED);
  expect(shown).toHaveLength(1);
  await pressOk();
  await scan(REJECTED);
  expect(shown).toHaveLength(1);
  await scan(RIGHT);
  expect(view.getByText(PREVIEW)).toBeTruthy();
});

it('takes a pasted pairing on the web after a rejected one', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  const webAlert = jest.fn();
  const { alert } = window;
  window.alert = webAlert;
  try {
    const view = await render(<ImportRemoteSignerScreen />);
    const paste = async (text: string) => {
      jest.mocked(getFromClipboard).mockResolvedValue(text);
      await fireEvent.press(view.getByText('Paste from Clipboard'));
    };
    await paste(REJECTED);
    await paste(REJECTED);
    expect(webAlert).toHaveBeenCalledTimes(2);
    await paste(RIGHT);
    expect(view.getByText(PREVIEW)).toBeTruthy();
  } finally {
    window.alert = alert;
  }
});
