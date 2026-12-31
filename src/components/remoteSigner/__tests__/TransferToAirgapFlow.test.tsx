/**
 * TASK-485: the private-key QR export needs a fresh prompt, never reads the key
 * when the prompt is refused, and drops the key-bearing QR when the app goes to
 * the background.
 *
 * SECURITY NOTE: all key material here is a made-up fixture.
 */
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, AppStateStatus, StyleSheet } from 'react-native';
import { expectNoticeSurface } from '@/components/common/__tests__/expectNoticeSurface';
import { darkTheme, lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';

const mockReveal = jest.fn(async () => new Uint8Array(64).fill(7));
const mockAuthSignals: (AbortSignal | undefined)[] = [];
let mockAuthFailure: string | null = null;

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    revealPrivateKey: (...args: unknown[]) => mockReveal(...(args as [])),
  },
}));
jest.mock('@/components/UnifiedAuthModal', () => () => null);
jest.mock('@/services/secure/freshAuth', () => {
  class FreshAuthError extends Error {
    code: string;
    constructor(code: string) {
      super('Authentication was ' + code);
      this.code = code;
    }
  }
  return {
    FreshAuthError,
    registerFreshAuthPrompter: () => () => {},
    withFreshAuth: (
      _reason: string,
      fn: (cap: object) => unknown,
      opts?: { signal?: AbortSignal }
    ) => {
      mockAuthSignals.push(opts?.signal);
      if (mockAuthFailure) {
        return Promise.reject(new FreshAuthError(mockAuthFailure));
      }
      return Promise.resolve(fn({}));
    },
  };
});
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
  AnimatedQRScanner: ({ onScan }: { onScan: (data: string) => void }) => {
    const { Text } = require('react-native');
    return <Text onPress={() => onScan('signed')}>scanner</Text>;
  },
}));
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: {
    decodePayload: () => ({ ok: true, id: 'request' }),
    createSingleTxnRequest: async () => ({ id: 'request' }),
    encodePayload: () => 'request',
    validateResponse: () => ({ valid: true }),
    isResponse: () => true,
    extractSignedTransactions: () => [new Uint8Array(1)],
  },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
const mockAssertNoKeyCopy = jest.fn();
jest.mock('@/services/wallet/accountCopies', () => ({
  assertNoKeyCopy: (...args: unknown[]) => mockAssertNoKeyCopy(...args),
}));
jest.mock('@/services/transactions', () => ({
  TransactionService: { buildVerificationTransaction: async () => ({}) },
}));
jest.mock('@/utils/signatureVerification', () => ({
  verifyAirgapTransferConfirmation: () => ({ valid: true }),
  verifySignedTransaction: () => ({ valid: true }),
  verifyRemoteSignerResponse: async () => ({ valid: true }),
}));
jest.mock('@/services/network/config', () => ({
  getNetworkConfig: () => ({ name: 'Test', nativeToken: 'VOI' }),
  findNetworkConfig: () => ({ kind: 'mainnet' }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

import { TransferToAirgapFlow } from '../TransferToAirgapFlow';
import { AccountCopyExistsError } from '@/types/wallet';

const account = {
  id: 'acc-1',
  address: 'A'.repeat(58),
  label: 'Main',
} as never;

const listeners: ((state: AppStateStatus) => void)[] = [];

beforeEach(() => {
  mockTheme = lightTheme;
  mockAuthFailure = null;
  mockAuthSignals.length = 0;
  mockReveal.mockClear();
  mockAssertNoKeyCopy.mockReset().mockResolvedValue(undefined);
  listeners.length = 0;
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as never;
    });
});

afterEach(() => jest.restoreAllMocks());

const renderFlow = async () =>
  render(
    <TransferToAirgapFlow
      account={account}
      onSuccess={jest.fn()}
      onCancel={jest.fn()}
    />
  );

/** Scans the airgap device's answer to the signing request. */
async function answerSigningRequest(
  view: Awaited<ReturnType<typeof renderFlow>>
) {
  await fireEvent.press(await view.findByText('Scan Signed Response'));
  await fireEvent.press(view.getByText('scanner'));
}

describe('TransferToAirgapFlow key export gate', () => {
  it('shows the QR only after the gated read succeeds', async () => {
    const view = await renderFlow();
    expect(mockReveal).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('I Understand, Continue'));
    await waitFor(() =>
      expect(view.getByText('QR:arc0300://fixture-qr-payload')).toBeTruthy()
    );
    expect(mockReveal).toHaveBeenCalledTimes(1);
  });

  it('stops with the message on a second copy: no prompt, no key read', async () => {
    mockAssertNoKeyCopy.mockRejectedValue(new AccountCopyExistsError());
    const view = await renderFlow();
    await fireEvent.press(view.getByText('I Understand, Continue'));
    await waitFor(() =>
      expect(
        view.getByText(
          "This account is in your wallet twice. Remove one copy in Settings first, so its key doesn't stay on this phone."
        )
      ).toBeTruthy()
    );
    expect(mockAssertNoKeyCopy).toHaveBeenCalledWith(account);
    // Every withFreshAuth call records its signal.
    expect(mockAuthSignals).toHaveLength(0);
    expect(mockReveal).not.toHaveBeenCalled();
    expect(view.queryByText(/QR:/)).toBeNull();
  });

  it('a refused prompt reads no key and shows no QR', async () => {
    mockAuthFailure = 'cancelled';
    const view = await renderFlow();
    await fireEvent.press(view.getByText('I Understand, Continue'));
    await act(async () => {});
    expect(mockReveal).not.toHaveBeenCalled();
    expect(view.queryByText(/QR:/)).toBeNull();
    // Shows nothing: back at the disclaimer, no error screen.
    expect(view.getByText('I Understand, Continue')).toBeTruthy();
    expect(view.queryByText(/Authentication required/)).toBeNull();
  });

  it('drops the key-bearing QR and returns to the disclaimer when the app backgrounds', async () => {
    const view = await renderFlow();
    await fireEvent.press(view.getByText('I Understand, Continue'));
    await waitFor(() =>
      expect(view.getByText('QR:arc0300://fixture-qr-payload')).toBeTruthy()
    );
    await act(async () => listeners.forEach((l) => l('background')));
    expect(view.queryByText(/QR:/)).toBeNull();
    expect(view.getByText('I Understand, Continue')).toBeTruthy();
  });

  it('does not drop the QR on inactive (the Face ID sheet makes the app inactive)', async () => {
    const view = await renderFlow();
    await fireEvent.press(view.getByText('I Understand, Continue'));
    await waitFor(() =>
      expect(view.getByText('QR:arc0300://fixture-qr-payload')).toBeTruthy()
    );
    await act(async () => listeners.forEach((l) => l('inactive')));
    expect(view.getByText('QR:arc0300://fixture-qr-payload')).toBeTruthy();
  });

  it('cancels the pending prompt when the flow unmounts', async () => {
    const view = await renderFlow();
    await fireEvent.press(view.getByText('I Understand, Continue'));
    await act(async () => {});
    expect(mockAuthSignals[0]?.aborted).toBe(false);
    await view.unmount();
    expect(mockAuthSignals[0]?.aborted).toBe(true);
  });
});

describe('TransferToAirgapFlow ink on solid fills', () => {
  const { error, onError, warning, onWarning } = FILL_INK_THEME.colors;

  it('draws the continue label and the remove button in the ink for their fill', async () => {
    mockTheme = FILL_INK_THEME;
    const view = await renderFlow();
    const textColor = (text: string) =>
      StyleSheet.flatten(view.getByText(text).props.style).color;
    const fill = (text: string) =>
      StyleSheet.flatten(view.getByText(text).parent!.props.style)
        .backgroundColor;
    expect(fill('I Understand, Continue')).toBe(warning);
    expect(textColor('I Understand, Continue')).toBe(onWarning);

    await fireEvent.press(view.getByText('I Understand, Continue'));
    await fireEvent.press(await view.findByText('Scan Confirmation QR'));
    await fireEvent.press(view.getByText('scanner'));
    await answerSigningRequest(view);
    await view.findByText('Remove Key and Complete Transfer');

    expect(fill('Remove Key and Complete Transfer')).toBe(error);
    expect(textColor('Remove Key and Complete Transfer')).toBe(onError);
    const [trash] = view.container.queryAll(
      (node) => node.type === 'Ionicons' && node.props.name === 'trash-outline'
    );
    expect(trash.props.color).toBe(onError);
  });
});

it('paints the transfer disclaimer on a warning surface', async () => {
  const view = await renderFlow();
  expectNoticeSurface(
    view.getByText(/For maximum security/).parent!,
    lightTheme.colors.warning,
    lightTheme.colors.warningLight
  );
});

it('paints the key removal warning on a danger surface', async () => {
  mockTheme = darkTheme;
  const view = await renderFlow();
  await fireEvent.press(view.getByText('I Understand, Continue'));
  await fireEvent.press(await view.findByText('Scan Confirmation QR'));
  await fireEvent.press(view.getByText('scanner'));
  await answerSigningRequest(view);
  const warning = await view.findByText(/Proceeding will permanently remove/);
  expect(warning.parent!).toHaveStyle({
    backgroundColor: darkTheme.colors.surface,
  });
  expectNoticeSurface(
    warning.parent!,
    darkTheme.colors.error,
    darkTheme.colors.dangerLight
  );
});
