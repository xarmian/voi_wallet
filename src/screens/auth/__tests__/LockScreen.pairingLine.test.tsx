// The lock screen says where a followed v1 link stands, in the place of the
// waiting request's summary, which is shown instead when there is one.
import React from 'react';
import { act, render } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { fakePairing } from '@/components/wcHost/__tests__/fakePairing';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import type { V1PairingState } from '@/services/walletconnect/v1/types';

let mockLocked = true;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      biometricEnabled: false,
      isLocked: mockLocked,
      isAuthenticated: !mockLocked,
    },
    unlock: jest.fn(),
    unlockWithBiometrics: jest.fn(),
    recheckAuthState: jest.fn(),
    consumeUnlockRefusal: jest.fn(),
  }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getPinThrottleState: jest.fn(async () => ({
      lockedUntil: null,
      attemptsRemaining: 5,
    })),
    getCredentialSource: jest.fn(async () => 'pin'),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));
jest.mock('@/services/wipe', () => ({ wipeAllLocalData: jest.fn() }));
jest.mock('@/services/wipe/notices', () => ({
  showWipeCompleteNotice: jest.fn(),
  showWipeIncompleteNotice: jest.fn(),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/components/common/LockTile', () => {
  const { Text } = require('react-native');
  return { LockTile: () => <Text>Lock tile</Text> };
});
let mockHeight = 844;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 390, height: mockHeight, scale: 3, fontScale: 1 }),
}));
let mockConnections: ReturnType<typeof fakePairing>;
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: { getInstance: () => mockConnections },
}));

import { RootLockFocusProvider } from '@/contexts/LockFocusContext';
import LockScreen from '../LockScreen';

const CONNECTING: V1PairingState = { phase: 'connecting' };
const UNREACHABLE: V1PairingState = { phase: 'failed', reason: 'unreachable' };
const UNANSWERED: V1PairingState = { phase: 'failed', reason: 'unanswered' };
const LINES: [V1PairingState, string][] = [
  [CONNECTING, 'Connecting to the website...'],
  [UNREACHABLE, "Couldn't connect to the website. Unlock to try again."],
  [UNANSWERED, 'No answer from the website. Unlock to try again.'],
];

let queue: RequestQueue;
beforeEach(() => {
  mockLocked = true;
  mockHeight = 844;
  mockConnections = fakePairing();
  queue = new RequestQueue({
    coordinator: { isOpen: () => true, subscribe: () => () => {} },
  });
  jest.spyOn(RequestQueue, 'getInstance').mockReturnValue(queue);
  jest
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockImplementation(() => {});
});
afterEach(() => {
  queue.__resetForTests();
  jest.restoreAllMocks();
});

const tree = () => (
  <RootLockFocusProvider>
    <LockScreen />
  </RootLockFocusProvider>
);
const show = (state: V1PairingState) =>
  act(async () => mockConnections.set(state));

it('says where the link stands, and nothing once it is gone', async () => {
  const view = await render(tree());
  for (const [state, line] of LINES) {
    await show(state);
    expect(view.getByText(line)).toBeTruthy();
    for (const [, other] of LINES)
      expect(view.queryAllByText(other)).toHaveLength(other === line ? 1 : 0);
  }
  expect(
    jest
      .mocked(AccessibilityInfo.announceForAccessibilityWithOptions)
      .mock.calls.map(([message]) => message)
  ).toEqual(LINES.map(([, line]) => line));
  await show(null);
  for (const [, line] of LINES) expect(view.queryByText(line)).toBeNull();
});

it('gives its place to the summary of a waiting request', async () => {
  const view = await render(tree());
  await show(CONNECTING);
  await act(async () => {
    queue.push({
      ref: { version: 1, kind: 'proposal', topic: 'fixture', id: 1 },
      payload: {},
      dapp: { name: 'fixture dapp', url: 'https://fixture.example' },
      firstSeenMs: Date.now(),
    });
  });
  expect(view.getByText('WalletConnect request waiting')).toBeTruthy();
  expect(view.queryByText(LINES[0][1])).toBeNull();
});

it('says nothing when the wallet is not locked', async () => {
  mockLocked = false;
  const view = await render(tree());
  await show(UNREACHABLE);
  expect(view.queryByText(LINES[1][1])).toBeNull();
});

it('makes room for the keypad on a small screen as the summary does', async () => {
  mockHeight = 700;
  const view = await render(tree());
  expect(view.getByText('Lock tile')).toBeTruthy();
  await show(CONNECTING);
  expect(view.queryByText('Lock tile')).toBeNull();
  await show(null);
  expect(view.getByText('Lock tile')).toBeTruthy();
});
