/**
 * A Ledger account's signing prompt while the "Reject proposal" sheet is open,
 * with the app-wide prompt host mounted beside the card.
 */
import React from 'react';
import { Alert, Keyboard, Platform } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { SIGNING_CANCELED } from '@/services/auth/userRejection';
import { withLedgerActivity } from '@/services/ledger/activity';
import { classifyProposal } from '@/services/messaging/groups/proposalShape';
import { a, b, list } from '@/services/messaging/groups/__tests__/fixtures';
import {
  bodies,
  ctx,
  group,
  pay,
} from '@/services/messaging/groups/__tests__/proposalFixtures';
import type { ProposalState } from '@/services/messaging/groups/proposals';
import type { GroupRow } from '@/store/groupsStore';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { closeSheets } from '@/utils/openSheets';

/** The animation of each native Modal rendered visible, in order. */
const mockShown: (string | undefined)[] = [];
jest.mock('react-native', () => {
  const native = jest.requireActual('react-native');
  const descriptors = Object.getOwnPropertyDescriptors(native);
  descriptors.Modal = {
    configurable: true,
    enumerable: true,
    value: (props: React.ComponentProps<typeof native.Modal>) => {
      if (props.visible !== false) mockShown.push(props.animationType);
      const { ShownModal } = require('@/__tests__/fixtures/ShownModal');
      return <ShownModal {...props} native={native.Modal} />;
    },
  };
  return Object.defineProperties({}, descriptors);
});
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: jest.fn() }),
  useIsFocused: () => true,
  useFocusEffect: (effect: () => void) =>
    require('react').useEffect(effect, [effect]),
}));
const mockReject = jest.fn();
jest.mock('@/services/messaging/groups/approve', () => ({
  ...jest.requireActual('@/services/messaging/groups/approve'),
  rejectProposal: (...args: unknown[]) => mockReject(...args),
}));
jest.mock('@/services/messaging/groups/sendReads', () => ({
  checkSend: async () => ({ quote: { total: 1000n } }),
}));
jest.mock('@/store/groupsStore', () => ({
  useGroupsStore: { getState: () => ({ refresh: async () => {} }) },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    disconnect: jest.fn(async () => {}),
    getConnectedDevice: () => null,
    getDevices: () => [],
    on: () => () => {},
    initialize: async () => {},
    startDiscovery: async () => () => {},
  },
}));

import LedgerPromptHost from '@/components/ledger/LedgerPromptHost';
import { ProposalCard } from '../ProposalCard';

type View = Awaited<ReturnType<typeof render>>;

const PROMPT = 'Confirm on Ledger';
const CONNECT = 'Connect Ledger';
const SHEET = 'Reject proposal';
const REASON = 'Reason (optional)';
const ANYWHERE = { includeHiddenElements: true };

const view = classifyProposal([pay()], ctx);
if (view.kind === 'unsupported') throw Error('Invalid fixture');
const state: ProposalState = {
  view,
  proposal: bodies()[0].proposal,
  proposer: a.addr,
  note: {
    txId: 'note',
    sender: a.addr,
    receiver: group,
    round: 20,
    intra: 1,
    time: 0,
    note: '',
  },
  status: 'waiting',
  approvals: new Map(),
  rejects: new Map(),
  withdrawn: false,
};
const row = {
  group,
  ...list,
  proposals: [state],
  localProposals: [],
  localApprovals: [],
  membership: 'member',
  historyStatus: 'ok',
  pendingApprovals: [],
  proposalRound: 20,
} as unknown as GroupRow;

const app = (card = true) => (
  <>
    <LedgerPromptHost />
    {card && (
      <ProposalCard
        state={state}
        row={row}
        address={b.addr}
        name={(address) => address.slice(0, 4)}
      />
    )}
  </>
);

/** The native Modals on screen; a hidden Modal renders nothing. */
const modals = (screen: View) =>
  screen.container.queryAll((node) => node.type === 'Modal');
/** The sheet's Modal, which must be the only native one. */
const sheetModal = (screen: View) => {
  const [modal, ...others] = modals(screen);
  expect(others).toEqual([]);
  expect(within(modal).getByText(SHEET, ANYWHERE)).toBeTruthy();
  return modal;
};
/** The Ledger prompt's own native Modal, which must be the topmost one. */
const promptModal = (screen: View) => {
  const modal = modals(screen).find((node) => within(node).queryByText(PROMPT));
  expect(modal).toBeDefined();
  expect(within(modal!).queryByText(SHEET, ANYWHERE)).toBeNull();
  return modal!;
};

interface Signing {
  signal: AbortSignal;
  finish: () => void;
  fail: (error: Error) => void;
}
/** A signature on the Ledger that settles when the test says so. */
function signing(outer?: AbortSignal) {
  const handle = {} as Signing;
  const result = withLedgerActivity(
    'sign',
    'ledger-1',
    (signal) =>
      new Promise<{ confirmed: boolean }>((resolve, reject) => {
        handle.signal = signal;
        handle.finish = () => resolve({ confirmed: true });
        handle.fail = reject;
        signal.addEventListener('abort', () =>
          reject(new Error(SIGNING_CANCELED))
        );
      }),
    outer
  );
  return { handle, result };
}

async function openSheet() {
  const screen = await render(app());
  await fireEvent.press(screen.getByLabelText('Reject'));
  await fireEvent.changeText(screen.getByLabelText(REASON), 'Later');
  await act(async () => jest.advanceTimersByTimeAsync(300));
  expect(screen.getByLabelText('Send rejection')).toBeEnabled();
  return screen;
}
async function startRejection() {
  let current!: Signing;
  mockReject.mockImplementation(({ signal }: { signal: AbortSignal }) => {
    const { handle, result } = signing(signal);
    current = handle;
    return result;
  });
  const screen = await openSheet();
  await fireEvent.press(screen.getByLabelText('Send rejection'));
  expect(mockReject).toHaveBeenCalledWith(
    expect.objectContaining({ reason: 'Later' })
  );
  return { screen, current };
}
function expectSheetKept(screen: View) {
  const sheet = within(sheetModal(screen));
  expect(screen.queryByText(PROMPT, ANYWHERE)).toBeNull();
  expect(sheet.getByLabelText(REASON).props.value).toBe('Later');
  expect(sheet.getByLabelText('Send rejection')).toBeEnabled();
}
/** A new Ledger activity is drawn by the app-wide host, in its own Modal. */
async function expectAppWidePrompt(screen: View) {
  let started!: ReturnType<typeof signing>;
  await act(async () => {
    started = signing();
  });
  expect(modals(screen)).toEqual([promptModal(screen)]);
  expect(screen.getAllByText(PROMPT, ANYWHERE)).toHaveLength(1);
  await act(async () => {
    started.handle.finish();
    await started.result;
  });
  expect(modals(screen)).toEqual([]);
}

beforeEach(() => {
  jest.useFakeTimers();
  resetCoverForTests();
  mockShown.length = 0;
  mockReject.mockReset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Keyboard, 'dismiss');
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('a link closes the sheet and keeps the reason', async () => {
  const screen = await openSheet();
  await act(async () => closeSheets());
  expect(modals(screen)).toEqual([]);
  await fireEvent.press(screen.getByLabelText('Reject'));
  expect(screen.getByLabelText(REASON).props.value).toBe('Later');
});

it('a link leaves the sheet open while the rejection is sent', async () => {
  const { screen, current } = await startRejection();
  await act(async () => closeSheets());
  expect(screen.getByLabelText(SHEET, ANYWHERE)).toBeTruthy();
  expect(current.signal.aborted).toBe(false);
  await act(async () => current.finish());
});

describe('on iOS', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'ios');
  });

  it('draws one prompt, inside the sheet, and dismisses the keyboard', async () => {
    const { screen, current } = await startRejection();
    expect(within(sheetModal(screen)).getByText(PROMPT)).toBeTruthy();
    expect(screen.getAllByText(PROMPT, ANYWHERE)).toHaveLength(1);
    // The sheet's own controls are behind the prompt.
    expect(screen.queryByLabelText('Send rejection')).toBeNull();
    expect(
      screen.getByLabelText(SHEET, ANYWHERE).props.accessibilityViewIsModal
    ).toBe(false);
    expect(Keyboard.dismiss).toHaveBeenCalled();
    expect(mockShown).not.toContain('fade');
    await act(async () => current.finish());
  });

  it('closes the prompt and the sheet when the rejection is sent', async () => {
    const { screen, current } = await startRejection();
    await act(async () => current.finish());
    expect(modals(screen)).toEqual([]);
    expect(screen.queryByText(PROMPT, ANYWHERE)).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('keeps the sheet and the reason when the signing fails', async () => {
    const { screen, current } = await startRejection();
    await act(async () => current.fail(new Error('Device busy')));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Group payment',
      expect.stringContaining('Device busy')
    );
    expectSheetKept(screen);
  });

  it('cancels the Ledger activity on Cancel and keeps the sheet', async () => {
    const { screen, current } = await startRejection();
    expect(current.signal.aborted).toBe(false);
    await fireEvent.press(
      within(sheetModal(screen)).getByRole('button', { name: 'Cancel' })
    );
    expect(current.signal.aborted).toBe(true);
    expect(Alert.alert).not.toHaveBeenCalled();
    expectSheetKept(screen);
  });

  it('connects a device inside the same Modal and returns on Close', async () => {
    const { screen, current } = await startRejection();
    await fireEvent.press(screen.getByLabelText('Connect Device'));
    const connect = within(sheetModal(screen));
    expect(connect.getByText(CONNECT)).toBeTruthy();
    expect(connect.getByText('No Ledger Devices Detected')).toBeTruthy();
    expect(screen.getAllByText(CONNECT, ANYWHERE)).toHaveLength(1);
    expect(screen.queryByText(PROMPT, ANYWHERE)).toBeNull();

    await fireEvent.press(connect.getByRole('button', { name: 'Close' }));
    expect(within(sheetModal(screen)).getByText(PROMPT)).toBeTruthy();
    expect(screen.queryByText(CONNECT, ANYWHERE)).toBeNull();
    expect(current.signal.aborted).toBe(false);
    expect(mockShown).not.toContain('slide');
    await act(async () => current.finish());
  });

  it('shows nothing during a lock and only the sheet after it', async () => {
    const { screen, current } = await startRejection();
    mockShown.length = 0;
    await act(async () => setCovered(true));
    expect(modals(screen)).toEqual([]);
    expect(screen.queryByText(PROMPT, ANYWHERE)).toBeNull();
    expect(mockShown).toEqual([]);

    await act(async () => setCovered(false));
    expect(within(sheetModal(screen)).getByText(PROMPT)).toBeTruthy();
    expect(new Set(mockShown)).toEqual(new Set(['none']));
    expect(current.signal.aborted).toBe(false);
    await act(async () => current.finish());
    expect(modals(screen)).toEqual([]);
  });

  it('leaves prompts to the app-wide host after the sheet closes', async () => {
    const screen = await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(modals(screen)).toEqual([]);
    await expectAppWidePrompt(screen);
  });

  it('leaves prompts to the app-wide host after the card unmounts', async () => {
    const screen = await openSheet();
    await screen.rerender(app(false));
    expect(modals(screen)).toEqual([]);
    await expectAppWidePrompt(screen);
  });
});

it('keeps the native prompt over the sheet on Android', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const { screen, current } = await startRejection();
  expect(modals(screen)).toHaveLength(2);
  const prompt = promptModal(screen);
  expect(screen.getAllByText(PROMPT, ANYWHERE)).toHaveLength(1);
  await act(async () => prompt.props.onRequestClose());
  expect(current.signal.aborted).toBe(true);
  expectSheetKept(screen);
});
