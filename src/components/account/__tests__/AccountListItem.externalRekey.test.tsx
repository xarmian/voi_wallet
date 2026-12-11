// TASK-458 (director ruling, 10-30): an external rekey (made outside the
// wallet) shows on the badge after the next normal refresh, with no persisted
// write. The refresh is the real networkRekeyStatus feed (ensure, which records
// each read into the display status); only the chain (getAccountRekeyInfo)
// and storage are mocked.
import React from 'react';
import { act, render } from '@testing-library/react-native';
import AccountListItem from '../AccountListItem';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { networkRekeyStatus } from '@/services/wallet/networkRekeyStatus';
import { clearRekeyDisplayStatus } from '@/store/rekeyDisplayStatus';

const mockChain: Record<string, object> = {};
// Holds the active network's (Voi's) read after it is issued.
let mockHold: Promise<void> | undefined;
// Holds every read before it is issued.
let mockIssueHold: Promise<void> | undefined;
let mockIssued = 0;
const mockStamp = (info: object) => {
  const { issueRekeyObservation, stampRekeyInfo } = jest.requireActual(
    '@/services/network/rekeyObservation'
  );
  return stampRekeyInfo(info, issueRekeyObservation());
};
let mockRekeyState: object = { status: 'loading' };
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (network: string) => ({
      getAccountRekeyInfo: async () => {
        if (mockIssueHold) await mockIssueHold;
        // Captured and stamped at issue, as NetworkService.getAccountRekeyInfo
        // does; a held response lands later with its original stamp.
        const rekeyInfo = mockStamp({ ...mockChain[network] });
        mockIssued++;
        if (mockHold && network === 'voi-mainnet') await mockHold;
        return rekeyInfo;
      },
    }),
  },
}));
// Persistence instruments: none of these may be written by a refresh.
const mockAsyncSet = jest.fn();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { setItem: (...a: unknown[]) => mockAsyncSet(...a) },
}));
const mockPlatformSet = jest.fn();
jest.mock('@/platform', () => ({
  storage: { setItem: (...a: unknown[]) => mockPlatformSet(...a) },
  secureStorage: { setItem: (...a: unknown[]) => mockPlatformSet(...a) },
}));
const mockUpdateMetadata = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    updateAccountMetadata: (...a: unknown[]) => mockUpdateMetadata(...a),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('../AccountAvatar', () => () => null);
let mockStoreAccounts: AccountMetadata[] = [];
jest.mock('@/store/walletStore', () => ({
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ wallet: { accounts: mockStoreAccounts } }),
    { getState: () => ({ wallet: { accounts: mockStoreAccounts } }) }
  ),
  // Chain state for this network has not loaded: the badge must come from
  // the refresh's display status, not the STANDARD record.
  useRekeyState: () => mockRekeyState,
  useAccountBalance: () => ({ balance: undefined, isLoading: false }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));

const standard = {
  id: 'acct',
  address: 'ORIGINAL_ADDRESS',
  type: AccountType.STANDARD,
} as AccountMetadata;
const row = () => (
  <AccountListItem account={standard} isActive={false} onSelect={jest.fn()} />
);
// A refresh after the status cache has lapsed: the service reads again.
const refresh = () =>
  act(async () => {
    networkRekeyStatus.invalidate();
    await networkRekeyStatus.ensure(standard.address);
  });
// Custody is unconfirmed until chain state loads, so the label never implies
// a key (Codex pass B #2).
const CHECKING = 'Rekeyed (Checking)';

beforeEach(() => {
  networkRekeyStatus.invalidate();
  clearRekeyDisplayStatus();
  mockStoreAccounts = [standard];
  mockChain['voi-mainnet'] = { isRekeyed: false };
  mockChain['algorand-mainnet'] = { isRekeyed: false };
  mockAsyncSet.mockReset();
  mockRekeyState = { status: 'loading' };
  mockHold = undefined;
  mockIssued = 0;
  mockIssueHold = undefined;
  mockPlatformSet.mockReset();
  mockUpdateMetadata.mockReset();
});

// Its expiry timers are cleared with the entries.
afterEach(() => networkRekeyStatus.invalidate());

it('external rekey, then refresh, then the badge reads Rekeyed, with no persisted write', async () => {
  const view = await render(row());
  await refresh();
  expect(view.queryByText('Rekeyed')).toBeNull();

  // Rekeyed outside the wallet: only the chain changes.
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  expect(view.queryByText('Rekeyed')).toBeNull();
  await refresh();
  expect(view.getByText(CHECKING)).toBeTruthy();
  expect(view.queryByText('Rekeyed')).toBeNull();

  expect(standard.type).toBe(AccountType.STANDARD);
  expect(mockUpdateMetadata).not.toHaveBeenCalled();
  expect(mockPlatformSet).not.toHaveBeenCalled();
  expect(mockAsyncSet).not.toHaveBeenCalled();
});

it('a failed refresh keeps the last known badge', async () => {
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  const view = await render(row());
  await refresh();
  expect(view.getByText(CHECKING)).toBeTruthy();
  mockChain['voi-mainnet'] = { isRekeyed: false, unavailable: true };
  await refresh();
  expect(view.getByText(CHECKING)).toBeTruthy();
});

it('a rekey on another network does not label this network', async () => {
  mockChain['algorand-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  const view = await render(row());
  await refresh();
  expect(view.queryByText('Rekeyed')).toBeNull();
  expect(view.queryByText(CHECKING)).toBeNull();
});

// Codex pass B #1: a loaded self snapshot must not mask a newer refresh.
it('a newer refresh overrides a loaded self snapshot, custody neutral', async () => {
  mockRekeyState = { status: 'loaded', isRekeyed: false, canSign: true };
  const view = await render(row());
  await refresh();
  expect(view.queryByText(CHECKING)).toBeNull();
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  await refresh();
  expect(view.getByText(CHECKING)).toBeTruthy();
});

it('an agreeing loaded snapshot keeps its confirmed custody label', async () => {
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  mockRekeyState = {
    status: 'loaded',
    isRekeyed: true,
    authAddress: 'OUTSIDE',
    canSign: false,
  };
  const view = await render(row());
  await refresh();
  expect(view.getByText('Rekeyed (No Key)')).toBeTruthy();
});

it('a signer whose key is not confirmed yet reads as checking', async () => {
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  mockRekeyState = {
    status: 'loaded',
    isRekeyed: true,
    authAddress: 'OUTSIDE',
    canSign: false,
    custodyUnconfirmed: true,
  };
  const view = await render(row());
  await refresh();
  expect(view.getByText(CHECKING)).toBeTruthy();
  expect(view.queryByText('Rekeyed (No Key)')).toBeNull();
});

// Codex pass C #3/#4 (ported from its harness, with reads stamped at issue).
it('an older refresh landing late never overwrites a newer rekey', async () => {
  let release!: () => void;
  mockHold = new Promise<void>((resolve) => (release = resolve));
  const older = networkRekeyStatus.ensure(standard.address);
  // Codex pass E #3: the older reads must be ISSUED (and held) first.
  while (mockIssued < 2) await act(async () => {});
  mockHold = undefined;
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  await refresh();
  const view = await render(row());
  expect(view.getByText(CHECKING)).toBeTruthy();
  await act(async () => {
    release();
    await older;
  });
  expect(view.getByText(CHECKING)).toBeTruthy();
});

it('a refresh issued before a wipe/reset never repopulates the cleared status', async () => {
  const { invalidateRekeyStatus } =
    await import('@/services/wallet/rekeyStatusInvalidation');
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  let release!: () => void;
  mockHold = new Promise<void>((resolve) => (release = resolve));
  const inFlight = networkRekeyStatus.ensure(standard.address);
  // The reads must be ISSUED (stamped) before the reset for this case.
  while (mockIssued < 2) await act(async () => {});
  await act(async () => invalidateRekeyStatus());
  await act(async () => {
    release();
    await inFlight;
  });
  const view = await render(row());
  expect(view.queryByText(CHECKING)).toBeNull();
});

// A read issued AFTER the reset is a genuine post-reset chain observation, so
// it is recorded (Codex pass C #4 reduces to this once reads are stamped at
// issue).
it('a read issued after a reset is a fresh observation and is recorded', async () => {
  const { invalidateRekeyStatus } =
    await import('@/services/wallet/rekeyStatusInvalidation');
  await act(async () => invalidateRekeyStatus());
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  await refresh();
  const view = await render(row());
  expect(view.getByText(CHECKING)).toBeTruthy();
});

// Codex pass D #2: a refresh begun before a wipe/reset, still waiting to
// issue its reads, issues them after the reset; the operation fence still
// drops them.
it('a refresh begun before a reset never writes, even if it reads after it', async () => {
  const { invalidateRekeyStatus } =
    await import('@/services/wallet/rekeyStatusInvalidation');
  mockChain['voi-mainnet'] = { isRekeyed: true, authAddress: 'OUTSIDE' };
  let release!: () => void;
  mockIssueHold = new Promise<void>((resolve) => (release = resolve));
  const stale = networkRekeyStatus.ensure(standard.address);
  await act(async () => invalidateRekeyStatus());
  expect(mockIssued).toBe(0);
  await act(async () => {
    release();
    await stale;
  });
  expect(mockIssued).toBe(2);
  const view = await render(row());
  expect(view.queryByText(CHECKING)).toBeNull();
});

// A status that couldn't be read says so instead of a blank label, until
// chain state loads (it replaces only the blank outcomes).
const UNKNOWN_LABEL = 'Rekey status unknown';
it('an unreadable status reads "Rekey status unknown" until chain state loads', async () => {
  mockChain['voi-mainnet'] = { isRekeyed: false, unavailable: true };
  const view = await render(row());
  expect(view.queryByText(UNKNOWN_LABEL)).toBeNull();
  await refresh();
  expect(view.getByText(UNKNOWN_LABEL)).toBeTruthy();

  mockRekeyState = { status: 'loaded', isRekeyed: false, canSign: true };
  await view.rerender(row());
  expect(view.queryByText(UNKNOWN_LABEL)).toBeNull();
});

it('an unreadable status keeps the labels that are not blank', async () => {
  mockChain['voi-mainnet'] = { isRekeyed: false, unavailable: true };
  const watch = {
    id: 'watch',
    address: 'WATCH_ADDRESS',
    type: AccountType.WATCH,
  } as AccountMetadata;
  mockStoreAccounts = [watch];
  const view = await render(
    <AccountListItem account={watch} isActive={false} onSelect={jest.fn()} />
  );
  await act(async () => {
    networkRekeyStatus.invalidate();
    await networkRekeyStatus.ensure(watch.address);
  });
  expect(view.getByText('Watch Only')).toBeTruthy();
  expect(view.queryByText(UNKNOWN_LABEL)).toBeNull();
});
