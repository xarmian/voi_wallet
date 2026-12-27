/**
 * The restore-result notice's offer buttons: each is disabled while its add
 * runs, so a second tap never adds twice.
 *
 * SECURITY NOTE: placeholder addresses only; nothing is added for real.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ refresh: jest.fn(async () => {}) }) },
}));
let mockCurrentNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockCurrentNetwork,
}));
const mockSwitch = jest.fn(async (_id: string) => {});
jest.mock('@/services/network/switchByPerson', () => ({
  switchNetworkByPerson: (id: string) => mockSwitch(id),
}));
const mockAddRekeyed = jest.fn();
const mockAddLegacy = jest.fn();
const mockAddHit = jest.fn();
jest.mock('@/services/wallet/postQuantumRestore', () => ({
  addRekeyedOffer: (o: unknown) => mockAddRekeyed(o),
  addLegacyWatch: () => mockAddLegacy(),
  addScanHitWatch: (id: string, hit: unknown) => mockAddHit(id, hit),
}));
jest.mock('@/services/wallet/postQuantumScan', () => ({
  cancelBackgroundSaltScans: jest.fn(),
}));

import RestoreResultNotice from '../RestoreResultNotice';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';
import type { NonCanonicalPQAddress } from '@/services/secure/falcon/saltScan';
import { NetworkId } from '@/types/network';

const branded = (a: string) => a as NonCanonicalPQAddress;

function publish() {
  useRestoreNoticeStore.getState().publish({
    source: 'phrase',
    added: [{ kind: 'post-quantum', address: 'F_ADDRESS' }],
    alreadyPresent: [],
    postQuantumUnavailable: false,
    rekeyedOffers: [
      {
        account: {
          address: 'REKEYED_ADDRESS',
          authAddress: 'F_ADDRESS',
          networkId: NetworkId.ALGORAND_MAINNET,
          networkName: 'Algorand',
          existsInWallet: false,
        },
        state: 'offered',
      },
    ],
    legacy: {
      address: branded('LEGACY_ADDRESS'),
      status: 'state',
      controlsCount: 0,
      added: false,
    },
    scans: [
      {
        accountId: 'f-id',
        address: 'F_ADDRESS',
        state: 'complete',
        hits: [
          {
            address: branded('HIT_ADDRESS'),
            salt: 7,
            networkId: NetworkId.VOI_MAINNET,
          },
        ],
        addedHits: [],
      },
    ],
  });
}

function deferred() {
  let resolve!: (ok: boolean) => void;
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => publish());
afterEach(() => useRestoreNoticeStore.getState().dismiss());

describe.each([
  ['a rekeyed account', 'Add account', 0, mockAddRekeyed],
  ['the Pera 7.1.0 account', 'Add as watch account', 0, mockAddLegacy],
  ['a scan hit', 'Add as watch account', 1, mockAddHit],
])('%s', (_name, label, index, add) => {
  it('is disabled while its add runs; a second tap adds nothing', async () => {
    const pending = deferred();
    add.mockReturnValue(pending.promise);
    const view = await render(<RestoreResultNotice />);
    const button = () => view.getAllByLabelText(label)[index];
    await fireEvent.press(button());
    expect(button().props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(button());
    expect(add).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(false);
      await pending.promise;
    });
    // A failed add can be tried again.
    expect(button().props.accessibilityState?.disabled).toBe(false);
  });
});

describe('the title', () => {
  it.each([
    ['phrase', 'Phrase restored'],
    ['file', 'Backup restored'],
    ['rescan', 'Post-quantum scan'],
  ] as const)('a %s notice reads "%s"', async (source, title) => {
    const notice = useRestoreNoticeStore.getState().notice!;
    useRestoreNoticeStore.getState().publish({ ...notice, source });
    const view = await render(<RestoreResultNotice />);
    expect(view.getByText(title)).toBeTruthy();
  });
});

it('names the network with the activity of an account that has none here, and switches on a tap', async () => {
  const { VOI_MAINNET, ALGORAND_MAINNET } = NetworkId;
  const notice = useRestoreNoticeStore.getState().notice!;
  useRestoreNoticeStore.getState().publish({
    ...notice,
    activity: [
      {
        account: { kind: 'standard', address: 'A_ADDRESS' },
        found: [ALGORAND_MAINNET],
        none: [VOI_MAINNET],
      },
      {
        account: { kind: 'post-quantum', address: 'F_ADDRESS' },
        found: [VOI_MAINNET],
        none: [ALGORAND_MAINNET],
      },
    ],
  });
  const view = await render(<RestoreResultNotice />);
  expect(
    view.getByText(
      'Activity on Algorand, none on Voi Network: standard account A_ADDRESS.'
    )
  ).toBeTruthy();
  expect(mockSwitch).not.toHaveBeenCalled();
  await fireEvent.press(view.getByLabelText('Switch to Algorand'));
  expect(mockSwitch.mock.calls).toEqual([[ALGORAND_MAINNET]]);

  mockCurrentNetwork = ALGORAND_MAINNET;
  await view.rerender(<RestoreResultNotice />);
  expect(view.queryByText(/standard account A_ADDRESS/)).toBeNull();
  expect(
    view.getByText(
      'Activity on Voi Network, none on Algorand: post-quantum account F_ADDRESS.'
    )
  ).toBeTruthy();
  mockCurrentNetwork = VOI_MAINNET;
});

describe('a key restored', () => {
  it('reads as one line per account, apart from the added ones', async () => {
    const notice = useRestoreNoticeStore.getState().notice!;
    useRestoreNoticeStore.getState().publish({
      ...notice,
      added: [{ kind: 'standard', address: 'A_ADDRESS' }],
      keyRestored: [{ kind: 'post-quantum', address: 'F_ADDRESS' }],
    });
    const view = await render(<RestoreResultNotice />);
    expect(view.getByText('Added: standard account.')).toBeTruthy();
    expect(
      view.getByText('Restored the key for the post-quantum account.')
    ).toBeTruthy();
    expect(view.queryByText(/Already in this wallet/)).toBeNull();
  });

  it('shows no such line for a notice without one', async () => {
    const view = await render(<RestoreResultNotice />);
    expect(view.queryByText(/Restored the key/)).toBeNull();
  });
});

describe('a partial result', () => {
  const A = { kind: 'standard', address: 'A_ADDRESS' } as const;
  it.each([
    [
      'the standard account added, the post-quantum one not',
      { added: [A], postQuantumFailed: 'no support' },
      'Your standard account was added, but the post-quantum account was not: no support',
    ],
    [
      "the standard account's key put back, the post-quantum account not added",
      { added: [], keyRestored: [A], postQuantumFailed: 'no support' },
      'The key for your standard account was added, but the post-quantum account was not: no support',
    ],
    [
      "the post-quantum account here, the standard account's key not put back",
      { standardKeyFailed: 'slot in use' },
      'Your post-quantum account is in this wallet, but the key for your standard account was not added: slot in use',
    ],
  ])('%s: one line with the reason', async (_name, change, line) => {
    const notice = useRestoreNoticeStore.getState().notice!;
    useRestoreNoticeStore.getState().publish({ ...notice, ...change });
    const view = await render(<RestoreResultNotice />);
    expect(view.getAllByText(/ but the /).map((n) => n.props.children)).toEqual(
      [line]
    );
  });

  it('a full result shows no such line', async () => {
    const view = await render(<RestoreResultNotice />);
    expect(view.queryByText(/ but the /)).toBeNull();
  });
});
