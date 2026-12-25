/**
 * A code the screen refuses gives one alert. The scanner waits until that is
 * closed, then reads on, so the right code opens the review without leaving
 * the screen.
 */
import React from 'react';
import { Alert, AppState, Platform, type AlertButton } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AppLockSignal } from '@/services/secure/appLockState';
import { AnimatedQRService } from '@/services/remoteSigner/animatedQR';
import { runWipeResets } from '@/services/wipe/gate';
import { AccountType } from '@/types/wallet';
import { getFromClipboard } from '@/utils/clipboard';
import {
  installCoveredAlerts,
  resetCoveredAlertsForTests,
} from '@/utils/coveredAlerts';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import SignRequestScannerScreen from '../SignRequestScannerScreen';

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
const mockNavigate = jest.fn();
let mockFocused = true;
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (callback: () => void) => {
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
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRScanner: jest.requireActual(
    '@/components/remoteSigner/AnimatedQRScanner'
  ).AnimatedQRScanner,
}));
// The real decoder, without the service's network and wallet imports.
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: {
    decodePayload: (data: string) => {
      const parsed = JSON.parse(data);
      if (!['req', 'res', 'pair'].includes(parsed.t))
        throw new Error('Invalid payload: missing or invalid version/type');
      return parsed;
    },
  },
}));
const mockSetPending = jest.fn();
const mockValidate = (request: { id: string }) =>
  request.id === 'expired'
    ? { valid: false, error: 'Request has expired (older than 5 minutes)' }
    : { valid: true };
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: (selector: (state: unknown) => unknown) =>
    selector({
      validateRequest: mockValidate,
      setPendingRequest: mockSetPending,
    }),
}));
let mockAccounts: { id: string; address: string; type: string }[] = [];
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: { accounts: mockAccounts } }),
}));
// The real key check, over a stand-in for the key storage.
let mockHasKey: (accountId: string) => Promise<boolean>;
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    probeSecretPresenceStrict: (id: string) => mockHasKey(id),
  },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({}));
jest.mock('@/services/secure/falcon/falconKeys', () => ({}));
jest.mock('@/services/network', () => ({}));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));
jest.mock('@/utils/jsqrLoader', () => ({ jsQR: null }));

const LONG = 'x'.repeat(3000);
const request = (id: string, signers = ['OWN'], extra = {}) =>
  JSON.stringify({
    v: 1,
    t: 'req',
    id,
    txns: signers.map((s) => ({ s })),
    ...extra,
  });
const RIGHT = request('right');
const REKEYED = request('rekeyed', ['REKEYED']);
const RESPONSE = JSON.stringify({ v: 1, t: 'res', id: 'response' });
const animated = (text: string) => AnimatedQRService.encode(text).frames;
const PROCESSING = 'Processing request...';

/** The alerts on the phone, newest last, each open until a button is pressed. */
interface OpenAlert {
  title?: string | null;
  message?: string | null;
  buttons: AlertButton[];
  dismiss?: () => void;
}
let shown: OpenAlert[];
const titles = () => shown.map(({ title }) => title);
const press = (label: string) => {
  const button = shown.at(-1)!.buttons.find(({ text }) => text === label);
  if (!button) throw new Error(`The alert has no ${label} button`);
  return act(async () => button.onPress?.());
};

let now = 0;
const originalAppState = AppState.currentState;
beforeEach(() => {
  now = 1_000_000;
  shown = [];
  mockFocused = true;
  mockHasKey = async () => true;
  mockAccounts = [
    { id: 'own', address: 'OWN', type: AccountType.STANDARD },
    { id: 'rekeyed', address: 'REKEYED', type: AccountType.REKEYED },
  ];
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
  resetCoveredAlertsForTests();
  resetCoverForTests();
  AppLockSignal.setUnlocked(false);
  AppState.currentState = originalAppState;
  jest.restoreAllMocks();
});

const open = async () => {
  const view = await render(<SignRequestScannerScreen />);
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
const lockAndUnlock = async () => {
  await act(async () => setCovered(true));
  await act(async () => setCovered(false));
};
const expectReviewOf = (code: string) => {
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith('RemoteSignerTransactionReview', {
    request: JSON.parse(code),
  });
  expect(mockSetPending).toHaveBeenCalledTimes(1);
};

describe.each([
  ['a code that is not a request', 'Invalid QR Code', [RESPONSE]],
  ['a request that is not valid', 'Invalid Request', [request('expired')]],
  [
    'a request for keys this device does not have',
    'Missing Keys',
    [request('other', ['ELSEWHERE'])],
  ],
  ['a code of another app', 'Invalid QR Code', ['https://example.com']],
  ['a code that cannot be decoded', 'Scan Error', ['ur:bytes/zz']],
  [
    'an animated code that is not a request',
    'Invalid QR Code',
    animated(JSON.stringify({ v: 1, t: 'res', x: LONG })),
  ],
])('after %s', (_name, title, wrong) => {
  it('shows one alert, waits until it is closed, and then reads the right code', async () => {
    const { view, scan } = await open();
    await scan(...wrong);
    expect(titles()).toEqual([title]);
    expect(view.queryByText(PROCESSING)).toBeNull();

    // Still in front of the camera while the alert is open, then another code.
    await scan(...wrong, ...wrong, RIGHT);
    expect(titles()).toEqual([title]);
    expect(mockNavigate).not.toHaveBeenCalled();

    await press('OK');
    await scan(...wrong, ...wrong);
    expect(titles()).toEqual([title]);

    await scan(RIGHT);
    expectReviewOf(RIGHT);
    expect(titles()).toEqual([title]);
  });
});

it('reads an animated request after an animated code that is not one', async () => {
  const right = request('animated', ['OWN'], { x: LONG });
  const { scan } = await open();
  await scan(...animated(JSON.stringify({ v: 1, t: 'res', x: LONG })));
  await press('OK');
  await scan(...animated(right));
  expect(titles()).toEqual(['Invalid QR Code']);
  expectReviewOf(right);
});

it('reads the right code after an animated code that cannot be decoded', async () => {
  const broken = animated(LONG);
  const { processFrame } = AnimatedQRService;
  jest
    .spyOn(AnimatedQRService, 'processFrame')
    .mockImplementation((decoder, frame) =>
      broken.includes(frame)
        ? {
            isComplete: true,
            isSuccess: false,
            progress: 100,
            receivedCount: 1,
            expectedCount: 1,
            error: 'Decoding failed',
          }
        : processFrame.call(AnimatedQRService, decoder, frame)
    );
  const { scan } = await open();
  await scan(...broken);
  expect(shown).toMatchObject([
    { title: 'Scan Error', message: 'Decoding failed' },
  ]);
  await press('OK');
  await scan(...broken);
  expect(shown).toHaveLength(1);
  await scan(RIGHT);
  expectReviewOf(RIGHT);
});

it('reads on when the phone closes the alert without a button', async () => {
  const { scan } = await open();
  await scan(RESPONSE);
  await act(async () => shown[0].dismiss?.());
  await scan(RIGHT);
  expectReviewOf(RIGHT);
});

describe('when the check for a rekeyed account key', () => {
  const COULD_NOT_CHECK = {
    title: "Couldn't Check Keys",
    message:
      "This device couldn't check whether it has the signing keys. Try again.",
  };
  const fails = async () => {
    throw new Error('storage timed out');
  };

  it('fails, says so, and Try Again opens the review without a new scan', async () => {
    mockHasKey = fails;
    const { view, scan } = await open();
    await scan(REKEYED);
    expect(shown).toMatchObject([COULD_NOT_CHECK]);
    expect(shown[0].buttons.map(({ text }) => text)).toEqual([
      'Cancel',
      'Try Again',
    ]);
    expect(view.queryByText(PROCESSING)).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();

    // Still failing: asked again, and still no review.
    await press('Try Again');
    expect(shown).toMatchObject([COULD_NOT_CHECK, COULD_NOT_CHECK]);
    expect(mockNavigate).not.toHaveBeenCalled();

    mockHasKey = async () => true;
    await press('Try Again');
    expect(shown).toHaveLength(2);
    expectReviewOf(REKEYED);
  });

  it('fails, reads the next code after Cancel', async () => {
    mockHasKey = fails;
    const { scan } = await open();
    await scan(REKEYED);
    await press('Cancel');
    await scan(REKEYED);
    expect(shown).toHaveLength(1);
    expect(mockNavigate).not.toHaveBeenCalled();
    await scan(RIGHT);
    expectReviewOf(RIGHT);
  });

  it('fails while the lock cover comes and goes, reads on after Cancel', async () => {
    mockHasKey = fails;
    const { scan } = await open();
    await scan(REKEYED);
    await lockAndUnlock();
    await scan(REKEYED);
    expect(shown).toHaveLength(1);
    await press('Cancel');
    await scan(REKEYED, RIGHT);
    expect(shown).toHaveLength(1);
    expectReviewOf(RIGHT);
  });

  it('finds no key, says that the key is missing', async () => {
    mockHasKey = async () => false;
    const { scan } = await open();
    await scan(REKEYED);
    expect(shown).toMatchObject([
      {
        title: 'Missing Keys',
        message: 'This device does not have the signing keys for:\nREKEYED',
      },
    ]);
  });

  it('fails beside a key that is certainly missing, names only that one', async () => {
    mockHasKey = fails;
    const { scan } = await open();
    await scan(request('both', ['REKEYED', 'OWN', 'ELSEWHERE']));
    expect(shown).toMatchObject([
      {
        title: 'Missing Keys',
        message: 'This device does not have the signing keys for:\nELSEWHERE',
      },
    ]);
  });
});

describe('a scan that comes while the screen is busy', () => {
  /** Starts a request whose key check is still running. */
  const startSlowCheck = async () => {
    let finish!: (hasKey: boolean) => void;
    const check = new Promise<boolean>((resolve) => (finish = resolve));
    mockHasKey = () => check;
    const screen = await open();
    await screen.scan(REKEYED);
    expect(screen.view.getByText(PROCESSING)).toBeTruthy();
    await lockAndUnlock();
    return {
      ...screen,
      finish: (has: boolean) => act(async () => finish(has)),
    };
  };

  it('opens one review when it is the same code', async () => {
    const { scan, finish } = await startSlowCheck();
    await scan(REKEYED);
    await finish(true);
    expectReviewOf(REKEYED);
  });

  it('is read once the first code was refused', async () => {
    const { scan, finish } = await startSlowCheck();
    await scan(RIGHT);
    await finish(false);
    expect(titles()).toEqual(['Missing Keys']);
    expect(mockNavigate).not.toHaveBeenCalled();
    await press('OK');
    expectReviewOf(RIGHT);
  });

  it('is dropped once the first code opened its review', async () => {
    const { scan, finish } = await startSlowCheck();
    await scan(RIGHT);
    await finish(true);
    expectReviewOf(REKEYED);
  });

  it('shows no second alert for a code still in view after an unlock', async () => {
    const { scan } = await open();
    await scan(RESPONSE);
    await lockAndUnlock();
    await scan(RESPONSE, RESPONSE);
    expect(shown).toHaveLength(1);
    await press('OK');
    await scan(RESPONSE);
    expect(shown).toHaveLength(1);
    await scan(RIGHT);
    expectReviewOf(RIGHT);
  });
});

describe('with an alert that the lock cover holds back', () => {
  const lockDuringCheck = async () => {
    AppState.currentState = 'active';
    AppLockSignal.setUnlocked(true);
    installCoveredAlerts();
    let finish!: (hasKey: boolean) => void;
    const check = new Promise<boolean>((resolve) => (finish = resolve));
    mockHasKey = () => check;
    const screen = await open();
    await screen.scan(REKEYED);
    await act(async () => {
      AppLockSignal.setUnlocked(false);
      setCovered(true);
    });
    await act(async () => finish(false));
    expect(shown).toHaveLength(0);
    return screen;
  };
  const unlock = () =>
    act(async () => {
      AppLockSignal.setUnlocked(true);
      setCovered(false);
    });

  it('shows it once after the unlock, and reads on when it is closed', async () => {
    const { scan } = await lockDuringCheck();
    await unlock();
    await scan(REKEYED);
    await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
    expect(titles()).toEqual(['Missing Keys']);
    await press('OK');
    await scan(REKEYED);
    expect(shown).toHaveLength(1);
    await scan(RIGHT);
    expectReviewOf(RIGHT);
  });

  it('reads on after the unlock when a wipe that failed dropped it', async () => {
    const { scan } = await lockDuringCheck();
    await act(async () => void runWipeResets());
    await unlock();
    await scan(RIGHT);
    expect(shown).toHaveLength(0);
    expectReviewOf(RIGHT);
  });
});

it('shows no alert over another screen that opened during the key check', async () => {
  let finish!: (hasKey: boolean) => void;
  const check = new Promise<boolean>((resolve) => (finish = resolve));
  mockHasKey = () => check;
  const { scan } = await open();
  await scan(REKEYED);
  mockFocused = false;
  await act(async () => finish(false));
  expect(shown).toHaveLength(0);
});

it('takes a pasted request on the web after a wrong one', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  const webAlert = jest.fn();
  const { alert } = window;
  window.alert = webAlert;
  try {
    const view = await render(<SignRequestScannerScreen />);
    const paste = async (text: string) => {
      jest.mocked(getFromClipboard).mockResolvedValue(text);
      await fireEvent.press(view.getByText('Paste from Clipboard'));
    };
    await paste(RESPONSE);
    await paste(RESPONSE);
    expect(webAlert).toHaveBeenCalledTimes(2);
    expect(webAlert).toHaveBeenCalledWith(
      'Invalid QR Code\n\nThis QR code is not a transaction signing request.'
    );
    await paste(RIGHT);
    expectReviewOf(RIGHT);
  } finally {
    window.alert = alert;
  }
});
