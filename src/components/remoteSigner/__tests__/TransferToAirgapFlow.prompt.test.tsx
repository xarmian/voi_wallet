/**
 * The key export's authentication prompt, drawn inside the transfer flow's own
 * Modal, beside the app-wide prompt host.
 *
 * SECURITY NOTE: all key material here is a made-up fixture.
 */
import React from 'react';
import { Alert, AppState, AppStateStatus } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AccountSecureStorage } from '@/services/secure';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

const mockReveal = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    revealPrivateKey: async (id: string, cap: never) => {
      require('@/services/secure/freshAuth').consumeFreshAuth(
        cap,
        'export_private_key'
      );
      mockReveal(id);
      return new Uint8Array(64).fill(7);
    },
  },
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    getPinThrottleState: jest.fn(async () => ({
      lockedUntil: null,
      attemptsRemaining: 5,
    })),
    verifyPin: jest.fn(),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
  },
}));
let mockBiometricEnabled = false;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: mockBiometricEnabled } }),
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(),
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('@/utils/keyIdentity', () => ({ keyBelongsToAddress: () => true }));
jest.mock('@/utils/arc0300', () => ({
  generateArc0300AccountExportUri: () => 'arc0300://fixture-qr-payload',
}));
jest.mock('@/components/remoteSigner/AnimatedQRCode', () => {
  const { Text } = require('react-native');
  return {
    AnimatedQRCode: ({ data }: { data: string }) => <Text>{`QR:${data}`}</Text>,
  };
});
jest.mock('@/components/remoteSigner/AnimatedQRScanner', () => ({
  AnimatedQRScanner: () => null,
}));
jest.mock('@/services/remoteSigner', () => ({ RemoteSignerService: {} }));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/wallet/accountCopies', () => ({
  assertNoKeyCopy: async () => {},
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/utils/signatureVerification', () => ({}));
jest.mock('@/services/network/config', () => ({
  findNetworkConfig: () => ({ kind: 'mainnet' }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}));

import FreshAuthHost from '@/components/FreshAuthHost';
import { withFreshAuth } from '@/services/secure/freshAuth';
import { TransferToAirgapFlow } from '../TransferToAirgapFlow';

const verifyPin = jest.mocked(AccountSecureStorage.verifyPin);
const authenticate = jest.mocked(LocalAuthentication.authenticateAsync);

const account = {
  id: 'acc-1',
  address: 'A'.repeat(58),
  label: 'Main',
} as never;
const onCancel = jest.fn();
const app = (flow: boolean) => (
  <>
    <FreshAuthHost />
    {flow && (
      <TransferToAirgapFlow
        account={account}
        onSuccess={jest.fn()}
        onCancel={onCancel}
      />
    )}
  </>
);
type View = Awaited<ReturnType<typeof render>>;

const PROMPT = "Unlock to show this account's key as a QR code";
const CONTINUE = 'I Understand, Continue';
const ANYWHERE = { includeHiddenElements: true };

/** The native Modals on screen; a hidden Modal renders nothing. */
const modals = (view: View) =>
  view.container.queryAll((node) => node.type === 'Modal');
const flowModal = (view: View) => {
  const [modal, ...others] = modals(view);
  expect(others).toEqual([]);
  expect(modal.props.presentationStyle).toBe('pageSheet');
  return modal;
};

async function openPrompt() {
  const view = await render(app(false));
  await view.rerender(app(true));
  await act(async () => flowModal(view).props.onShow());
  // fireEvent.press would wait for the handler, which waits for the prompt.
  const button = view.getByText(CONTINUE).parent!;
  await act(async () => button.props.onClick({ stopPropagation() {} }));
  return view;
}
async function enterPin(view: View) {
  for (const digit of ['1', '2', '3', '4', '5', '6'])
    await fireEvent.press(view.getByText(digit));
}
function expectDisclaimer(view: View) {
  const flow = within(flowModal(view));
  expect(flow.getByText(CONTINUE)).toBeTruthy();
  expect(view.queryByText(PROMPT, ANYWHERE)).toBeNull();
  expect(view.queryByText('Transfer Failed', ANYWHERE)).toBeNull();
}
function expectNothingRead(view: View) {
  expect(mockReveal).not.toHaveBeenCalled();
  expect(view.queryByText(/QR:/, ANYWHERE)).toBeNull();
}

const appStateListeners = new Set<(state: AppStateStatus) => void>();
beforeEach(() => {
  resetCoverForTests();
  mockBiometricEnabled = false;
  verifyPin.mockReset().mockResolvedValue(true);
  authenticate.mockReset();
  appStateListeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, on) => {
    const listener = on as (state: AppStateStatus) => void;
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) } as never;
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('shows one prompt, inside the flow, and hides the sheet behind it', async () => {
  const view = await openPrompt();
  expect(within(flowModal(view)).getByText(PROMPT)).toBeTruthy();
  expect(view.getAllByText(PROMPT, ANYWHERE)).toHaveLength(1);
  expect(view.getByText('1')).toBeTruthy();
  // The prompt and the hidden sheet have the same title.
  expect(view.getAllByText('Transfer to Airgap')).toHaveLength(1);
  expect(view.getAllByText('Transfer to Airgap', ANYWHERE)).toHaveLength(2);
  expectNothingRead(view);
});

it('reads the key once, after a correct PIN, and shows the QR', async () => {
  const view = await openPrompt();
  let settle!: (valid: boolean) => void;
  verifyPin.mockReturnValue(new Promise((resolve) => (settle = resolve)));
  await enterPin(view);
  expect(verifyPin).toHaveBeenCalledWith('123456');
  expectNothingRead(view);
  await act(async () => settle(true));
  expect(mockReveal).toHaveBeenCalledTimes(1);
  expect(mockReveal).toHaveBeenCalledWith('acc-1');
  expect(
    within(flowModal(view)).getByText('QR:arc0300://fixture-qr-payload')
  ).toBeTruthy();
  expect(view.queryByText(PROMPT, ANYWHERE)).toBeNull();
  expect(view.getByText('Transfer to Airgap')).toBeTruthy();
});

it('reads nothing after a wrong PIN and keeps the prompt open', async () => {
  verifyPin.mockResolvedValue(false);
  const view = await openPrompt();
  jest.mocked(AccountSecureStorage.getPinThrottleState).mockResolvedValueOnce({
    lockedUntil: null,
    attemptsRemaining: 4,
  });
  await enterPin(view);
  expect(Alert.alert).toHaveBeenCalledWith(
    'Incorrect PIN',
    '4 attempts remaining',
    undefined
  );
  expect(within(flowModal(view)).getByText(PROMPT)).toBeTruthy();
  expectNothingRead(view);
});

it.each([
  ['Cancel', (view: View) => fireEvent.press(view.getByText('Cancel'))],
  [
    "the Modal's close request",
    (view: View) => act(async () => flowModal(view).props.onRequestClose()),
  ],
] as const)(
  'returns to the disclaimer with no error on %s',
  async (_name, cancel) => {
    const view = await openPrompt();
    await cancel(view);
    expectDisclaimer(view);
    expectNothingRead(view);
    expect(onCancel).not.toHaveBeenCalled();

    // With no prompt open, the close request closes the flow.
    await act(async () => flowModal(view).props.onRequestClose());
    expect(onCancel).toHaveBeenCalledTimes(1);
  }
);

it('drops a PIN check that settles after a close request', async () => {
  const view = await openPrompt();
  let settle!: (valid: boolean) => void;
  verifyPin.mockReturnValue(new Promise((resolve) => (settle = resolve)));
  await enterPin(view);
  await act(async () => flowModal(view).props.onRequestClose());
  await act(async () => settle(true));
  expectDisclaimer(view);
  expectNothingRead(view);
});

it('reads the key once, straight after a successful scan', async () => {
  mockBiometricEnabled = true;
  let settle!: (result: { success: true }) => void;
  authenticate.mockReturnValue(new Promise((resolve) => (settle = resolve)));
  const view = await openPrompt();
  expect(authenticate).toHaveBeenCalledTimes(1);
  expect(authenticate).toHaveBeenCalledWith(
    expect.objectContaining({ promptMessage: PROMPT })
  );
  expectNothingRead(view);
  await act(async () => settle({ success: true }));
  expect(view.queryByText('Confirm')).toBeNull();
  expect(mockReveal).toHaveBeenCalledTimes(1);
  expect(view.getByText('QR:arc0300://fixture-qr-payload')).toBeTruthy();
});

describe.each([
  [
    'a lock',
    async (view: View) => {
      await act(async () => setCovered(true));
      expect(modals(view)).toEqual([]);
    },
    () => act(async () => setCovered(false)),
  ],
  [
    'going to the background',
    () =>
      act(async () =>
        [...appStateListeners].forEach((listener) => listener('background'))
      ),
    async () => {},
  ],
  [
    'unmounting the flow',
    (view: View) => view.rerender(app(false)),
    (view: View) => view.rerender(app(true)),
  ],
] as const)('%s', (_name, interrupt, resume) => {
  it('closes an open prompt', async () => {
    const view = await openPrompt();
    expect(view.getByText(PROMPT)).toBeTruthy();
    await interrupt(view);
    expect(view.queryByText(PROMPT, ANYWHERE)).toBeNull();
    expectNothingRead(view);
    await resume(view);
    expectDisclaimer(view);
    expectNothingRead(view);
  });

  it('drops a PIN check that settles afterwards', async () => {
    const view = await openPrompt();
    let settle!: (valid: boolean) => void;
    verifyPin.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    await enterPin(view);
    expect(verifyPin).toHaveBeenCalledTimes(1);
    await interrupt(view);
    await act(async () => settle(true));
    expectNothingRead(view);
    await resume(view);
    expectDisclaimer(view);
    expectNothingRead(view);
  });
});

it('leaves requests from elsewhere to the app-wide host after the flow unmounts', async () => {
  const view = await render(app(false));
  await view.rerender(app(true));
  await view.rerender(app(false));
  expect(modals(view)).toEqual([]);
  const read = jest.fn(async () => 'revealed');
  let result!: Promise<string>;
  await act(async () => {
    result = withFreshAuth('reveal_recovery_phrase', read);
  });
  const [host, ...others] = modals(view);
  expect(others).toEqual([]);
  expect(host.props.transparent).toBe(true);
  expect(within(host).getByText('Your recovery phrase')).toBeTruthy();
  await enterPin(view);
  await expect(result).resolves.toBe('revealed');
  expect(read).toHaveBeenCalledTimes(1);
});
