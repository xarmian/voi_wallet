/**
 * Font scaling on the PIN keypads of the three authentication modals. The keys
 * are fixed-size and don't grow with the system text size, so an unbounded
 * digit is clipped by its key at the largest accessibility sizes. Each digit
 * caps its font scale at the shared keypad ceiling; titles and messages keep
 * scaling freely.
 *
 * UnifiedAuthModal is a centred card with a max height, so at large text sizes
 * its header and body scroll inside the card while Cancel stays fixed below.
 *
 * SECURITY NOTE: no key material; storage is a mocked sink.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER } from '@/constants/accessibility';

jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    isBiometricEnabled: jest.fn(async () => false),
    verifyPin: jest.fn(async () => false),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
  },
}));
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => false),
  isEnrolledAsync: jest.fn(async () => false),
  authenticateAsync: jest.fn(),
}));

// Types-only at runtime; avoid loading the heavy controller / native ledger deps.
jest.mock('@/services/auth/transactionAuthController', () => ({}));
jest.mock('@/services/transactions/unifiedSigner', () => ({}));
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRCode: () => null,
  AnimatedQRScanner: () => null,
}));
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: {
    decodePayload: jest.fn(),
    encodePayload: jest.fn(() => ''),
  },
}));
jest.mock('@/types/remoteSigner', () => ({
  isRemoteSignerResponse: jest.fn(() => false),
}));

import UnifiedAuthModal from '../UnifiedAuthModal';
import UnifiedTransactionAuthModal from '../UnifiedTransactionAuthModal';
import SignerAuthModal from '../remoteSigner/SignerAuthModal';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

type View = Awaited<ReturnType<typeof render>>;

const expectDigitsCapped = (view: View) => {
  for (const digit of DIGITS) {
    const texts = view.getAllByText(digit);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text.props.maxFontSizeMultiplier).toBe(
        KEYPAD_DIGIT_MAX_FONT_SIZE_MULTIPLIER
      );
    }
  }
};

const expectScales = (view: View, label: string) => {
  expect(view.getByText(label).props.maxFontSizeMultiplier).toBeUndefined();
};

// Mirrors TransactionAuthController.getInitialState() in the PIN entry state:
// the modal shows its bottom sheet with the keypad.
const authenticatingState = () => ({
  state: 'authenticating',
  error: null,
  requiresPin: true,
  requiresBiometric: false,
  biometricAvailable: false,
  pinAttempts: 0,
  maxPinAttempts: 5,
  isLocked: false,
  isLedgerFlow: false,
  ledgerStatus: 'idle',
  ledgerDevice: null,
  ledgerError: null,
  isRemoteSignerFlow: false,
  remoteSignerStatus: 'idle',
  remoteSignerRequest: null,
  remoteSignerError: null,
  signingProgress: null,
  result: null,
});

const makeController = () => ({
  resumeDeferredStart: jest.fn(async () => {}),
  setStartGate: jest.fn(),
  getState: jest.fn(() => authenticatingState()),
  subscribe: jest.fn(() => () => {}),
  initializeSigningFlow: jest.fn(async () => {}),
  cancel: jest.fn(),
  resetAfterDismiss: jest.fn(),
  authenticateWithReviewGrant: jest.fn(async () => false),
  authenticateWithPin: jest.fn(async () => false),
  authenticateWithBiometrics: jest.fn(async () => {}),
  retryLedgerConnection: jest.fn(),
  startRemoteSignerScan: jest.fn(),
  processRemoteSignerResponse: jest.fn(async () => {}),
  cancelRemoteSignerFlow: jest.fn(),
});

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
};

const scrollAncestor = (node: Node): Node | null => {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'RCTScrollView') return n;
  }
  return null;
};

describe('UnifiedAuthModal', () => {
  const element = () => (
    <UnifiedAuthModal visible onSuccess={jest.fn()} onCancel={jest.fn()} />
  );

  it('caps every keypad digit; the title and message keep scaling', async () => {
    const view = await render(element());
    await act(async () => {});
    expectDigitsCapped(view);
    expectScales(view, 'Authentication Required');
    expectScales(view, 'Please authenticate to continue');
  });

  it('scrolls the header and keypad inside the card; Cancel stays outside', async () => {
    const view = await render(element());
    await act(async () => {});

    const digit = view.getByText('5') as unknown as Node;
    const scroll = scrollAncestor(digit);
    expect(scroll).not.toBeNull();
    const title = view.getByText('Authentication Required') as unknown as Node;
    expect(scrollAncestor(title)).toBe(scroll);

    expect(StyleSheet.flatten(scroll!.props.style as never)).toEqual(
      expect.objectContaining({ flexGrow: 0, flexShrink: 1 })
    );
    expect(scroll!.props.keyboardShouldPersistTaps).toBe('handled');

    const cancel = view.getByText('Cancel') as unknown as Node;
    expect(scrollAncestor(cancel)).toBeNull();
  });
});

describe('UnifiedTransactionAuthModal (PIN bottom sheet)', () => {
  it('caps every keypad digit; the title and message keep scaling', async () => {
    const view = await render(
      <UnifiedTransactionAuthModal
        visible
        controller={makeController() as never}
        request={{} as never}
        onComplete={jest.fn()}
        onCancel={jest.fn()}
      />
    );
    await act(async () => {});
    expectDigitsCapped(view);
    expectScales(view, 'Authenticate');
    expectScales(view, 'Authenticate to complete this transaction');
  });
});

describe('SignerAuthModal', () => {
  it('caps every keypad digit; the title and message keep scaling', async () => {
    const view = await render(
      <SignerAuthModal
        visible
        message="Sign the request"
        onSuccess={jest.fn()}
        onCancel={jest.fn()}
      />
    );
    await act(async () => {});
    expectDigitsCapped(view);
    expectScales(view, 'Authenticate');
    expectScales(view, 'Sign the request');
  });
});
