import React from 'react';
import { act, render } from '@testing-library/react-native';
import { resetCoverForTests } from '@/utils/lockCover';
import { AnimatedQRService } from '@/services/remoteSigner/animatedQR';
import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';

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
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: { getCredentialSource: jest.fn(async () => 'pin') },
}));
jest.mock('@/services/transactions/unifiedSigner', () => ({}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRCode: () => null,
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
    encodePayload: jest.fn(() => ''),
  },
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));

const WRONG_CODE =
  "That isn't the signed response. Scan the code shown on your signer device.";
const RESPONSE = { v: 1, t: 'res', id: 'request-1', ok: true, sigs: [] };
const LONG = 'x'.repeat(3000);

const state = {
  state: 'authenticating',
  error: null,
  isLocked: false,
  isLedgerFlow: false,
  ledgerStatus: 'idle',
  ledgerError: null,
  isRemoteSignerFlow: true,
  remoteSignerStatus: 'waiting_signature',
  remoteSignerRequest: null,
  remoteSignerError: null,
  signingProgress: null,
  result: null,
};

let now = 0;
let processResponse: jest.Mock;
const open = async () =>
  render(
    <UnifiedTransactionAuthModal
      visible
      controller={
        {
          getState: () => state,
          subscribe: () => () => {},
          processRemoteSignerResponse: processResponse,
        } as never
      }
      request={{ type: 'voi_transfer' } as never}
      onComplete={jest.fn()}
      onCancel={jest.fn()}
    />
  );
const scan = async (view: Awaited<ReturnType<typeof open>>, data: string) => {
  now += 200;
  await act(async () =>
    view.getByTestId('camera').props.onBarcodeScanned({ data })
  );
};

beforeEach(() => {
  now = 1_000_000;
  mockCameraMounts = 0;
  processResponse = jest.fn(async () => {});
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

it.each([
  ['a request code', [JSON.stringify({ v: 1, t: 'req', id: 'request-1' })]],
  ['a code of another app', ['https://example.com']],
  ['a code that cannot be decoded', ['ur:bytes/zz']],
  [
    'an animated request code',
    AnimatedQRService.encode(JSON.stringify({ v: 1, t: 'req', x: LONG }))
      .frames,
  ],
])(
  'says that %s is wrong and still reads the right one',
  async (_name, codes) => {
    const view = await open();
    expect(view.queryByText(WRONG_CODE)).toBeNull();
    for (const code of codes) await scan(view, code);
    expect(view.getByText(WRONG_CODE)).toBeTruthy();
    expect(processResponse).not.toHaveBeenCalled();

    // Held in front of the camera, it changes nothing.
    const shown = JSON.stringify(view.toJSON());
    for (let i = 0; i < 3; i++)
      for (const code of codes) {
        await scan(view, code);
        expect(JSON.stringify(view.toJSON())).toBe(shown);
      }
    expect(mockCameraMounts).toBe(1);

    await scan(view, JSON.stringify(RESPONSE));
    expect(processResponse).toHaveBeenCalledTimes(1);
    expect(processResponse).toHaveBeenCalledWith(RESPONSE);
    expect(view.queryByText(WRONG_CODE)).toBeNull();
  }
);

it('reads an animated response after an animated wrong code', async () => {
  const view = await open();
  const wrong = AnimatedQRService.encode(
    JSON.stringify({ v: 1, t: 'req', x: LONG })
  ).frames;
  const response = { ...RESPONSE, x: LONG };
  for (const code of wrong) await scan(view, code);
  expect(view.getByText(WRONG_CODE)).toBeTruthy();

  const right = AnimatedQRService.encode(JSON.stringify(response)).frames;
  await scan(view, right[0]);
  expect(view.queryByText(WRONG_CODE)).toBeNull();
  for (const code of right.slice(1)) await scan(view, code);
  expect(processResponse).toHaveBeenCalledTimes(1);
  expect(processResponse).toHaveBeenCalledWith(response);
});

it('sends one response once, however often it is read', async () => {
  const view = await open();
  for (let i = 0; i < 3; i++) await scan(view, JSON.stringify(RESPONSE));
  await scan(view, JSON.stringify({ ...RESPONSE, id: 'request-2' }));
  expect(processResponse).toHaveBeenCalledTimes(1);
});
