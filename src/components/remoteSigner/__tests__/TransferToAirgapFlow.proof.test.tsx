/**
 * TASK-970: the online wallet offers to remove its key only after the airgap
 * device has answered a signing request built in this run.
 *
 * The confirmation, the request, every signature and every check of them are
 * real; the node, the prompt, the key read and the conversion are mocked.
 *
 * SECURITY NOTE: every key is a throwaway account generated at runtime.
 */
import React from 'react';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import { AppState, AppStateStatus } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

let mockSk = new Uint8Array(64);
const mockReveal = jest.fn(async () => Uint8Array.from(mockSk));
const mockConvert = jest.fn();
let mockScan: (data: string) => unknown = () => {};

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  randomUUID: () => jest.requireActual('crypto').randomUUID(),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { revealPrivateKey: () => mockReveal() },
}));
jest.mock('@/services/secure/freshAuth', () => ({
  registerFreshAuthPrompter: () => () => {},
  withFreshAuth: async (_reason: string, fn: (cap: object) => unknown) =>
    fn({}),
}));
jest.mock('@/components/UnifiedAuthModal', () => () => null);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    convertStandardToRemoteSigner: (...args: unknown[]) => mockConvert(...args),
  },
}));
jest.mock('@/services/wallet/accountCopies', () => ({
  assertNoKeyCopy: async () => {},
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    on: () => () => {},
    off: () => {},
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {},
  LedgerAlgorandService: {},
}));
let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
jest.mock('@/components/remoteSigner/AnimatedQRCode', () => {
  const { Text } = require('react-native');
  return {
    AnimatedQRCode: ({ data }: { data: string }) => (
      <Text testID="qr">{data}</Text>
    ),
  };
});
jest.mock('@/components/remoteSigner/AnimatedQRScanner', () => ({
  AnimatedQRScanner: ({ onScan }: { onScan: (data: string) => unknown }) => {
    mockScan = onScan;
    const { Text } = require('react-native');
    return <Text>scanner</Text>;
  },
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));

import { TransferToAirgapFlow } from '../TransferToAirgapFlow';
import { NetworkService } from '@/services/network';
import * as networkConfig from '@/services/network/config';
import { RemoteSignerService } from '@/services/remoteSigner';
import * as signatureVerification from '@/utils/signatureVerification';
import { NetworkId } from '@/types/network';
import type { RemoteSignerRequest } from '@/types/remoteSigner';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

const NET = NetworkId.VOI_MAINNET;
const config = networkConfig.getNetworkConfig(NET);
const CONTINUE = 'I Understand, Continue';
const REMOVE = 'Remove Key and Complete Transfer';
const CAN_SIGN =
  'Your airgap device has received the account and can sign transactions.';
const WRONG_ANSWER =
  "This isn't the answer to the code on this screen. Scan that code with your airgap device, sign it there, then try again.";

const suggestedParams = (firstValid: number): algosdk.SuggestedParams => ({
  fee: 1000,
  minFee: 1000,
  flatFee: true,
  firstValid,
  lastValid: firstValid + 999,
  genesisID: config.genesisId,
  genesisHash: new Uint8Array(Buffer.from(config.genesisHash, 'base64')),
});

let account: algosdk.Account;
let address: string;
const onSuccess = jest.fn();
const onCancel = jest.fn();
const listeners = new Set<(state: AppStateStatus) => void>();
/** How often a request was built: each one asks the node for its parameters. */
let builds = 0;

const selfPayment = (firstValid: number, of = address) =>
  algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: of,
    receiver: of,
    amount: 0,
    suggestedParams: suggestedParams(firstValid),
    note: new Uint8Array(
      Buffer.from('Airgap signer verification - DO NOT SUBMIT')
    ),
  });
const respond = (id: string, signed: Uint8Array) =>
  RemoteSignerService.encodePayload(
    RemoteSignerService.createSuccessResponse(id, [signed])
  );
/** The confirmation an airgap device shows after an import, any version. */
const confirmation = () =>
  respond(`verify-${Date.now()}`, selfPayment(1).signTxn(account.sk));
const requested = (request: RemoteSignerRequest) =>
  algosdk.decodeUnsignedTransaction(Buffer.from(request.txns[0].b, 'base64'));
/** What an airgap device with the key answers to a request. */
const answer = (request: RemoteSignerRequest) =>
  respond(request.id, requested(request).signTxn(account.sk));

type View = Awaited<ReturnType<typeof render>>;
const element = (of = { id: 'acc-1', address }) => (
  <TransferToAirgapFlow
    account={{ ...of, label: 'Main' } as never}
    onSuccess={onSuccess}
    onCancel={onCancel}
  />
);
const scan = (data: string) => act(async () => void (await mockScan(data)));

/** Exports the key and scans the confirmation, up to the signing request. */
async function confirmTransfer(view: View): Promise<RemoteSignerRequest> {
  await fireEvent.press(view.getByText(CONTINUE));
  await fireEvent.press(await view.findByText('Scan Confirmation QR'));
  await scan(confirmation());
  return shownRequest(view);
}
async function shownRequest(view: View): Promise<RemoteSignerRequest> {
  await view.findByText('Scan Signed Response');
  const payload = RemoteSignerService.decodePayload(
    view.getByTestId('qr').props.children
  );
  expect(RemoteSignerService.isRequest(payload)).toBe(true);
  return payload as RemoteSignerRequest;
}
async function scanAnswer(view: View, data: string) {
  await fireEvent.press(view.getByText('Scan Signed Response'));
  await scan(data);
}
function expectKeyStays(view: View) {
  expect(view.queryByText(REMOVE)).toBeNull();
  expect(view.queryByText(CAN_SIGN)).toBeNull();
  expect(mockConvert).not.toHaveBeenCalled();
}
const background = () =>
  act(async () => [...listeners].forEach((listener) => listener('background')));

const cover = () => act(async () => setCovered(true));
const uncover = () => act(async () => setCovered(false));
/** Opens the scanner, and scans an answer whose check ends with `finish`. */
async function startSlowCheck(view: View, data: string) {
  let finish!: (result: { valid: boolean }) => void;
  jest
    .spyOn(signatureVerification, 'verifyRemoteSignerResponse')
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await fireEvent.press(view.getByText('Scan Signed Response'));
  await act(async () => void mockScan(data));
  expect(view.getByText('Verifying signature...')).toBeTruthy();
  return () => act(async () => finish({ valid: true }));
}
function expectNoKeyCode(view: View) {
  expect(view.queryByTestId('qr')).toBeNull();
  expect(JSON.stringify(view.toJSON()) ?? '').not.toContain('privatekey');
}

beforeEach(() => {
  resetCoverForTests();
  builds = 0;
  mockNetwork = NET;
  account = algosdk.generateAccount();
  address = account.addr.toString();
  mockSk = Uint8Array.from(account.sk);
  mockConvert.mockReset().mockResolvedValue({ id: 'acc-1' });
  listeners.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, on) => {
    const listener = on as (state: AppStateStatus) => void;
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) } as never;
  });
  let round = 1000;
  Object.assign(NetworkService.getInstance(NET), {
    algodClient: {
      getTransactionParams: () => ({
        do: async () => {
          builds += 1;
          return suggestedParams(round++);
        },
      }),
    },
  });
});
afterEach(() => jest.restoreAllMocks());

it('removes the key once, after the airgap device answers the request', async () => {
  const view = await render(element());
  const request = await confirmTransfer(view);
  expect(request.txns[0].s).toBe(address);
  expectKeyStays(view);

  await scanAnswer(view, answer(request));
  expect(view.getByText(CAN_SIGN)).toBeTruthy();
  await fireEvent.press(view.getByText(REMOVE));
  expect(await view.findByText('Transfer Complete')).toBeTruthy();
  expect(mockConvert).toHaveBeenCalledTimes(1);
  expect(mockConvert).toHaveBeenCalledWith(
    'acc-1',
    expect.stringMatching(/^airgap-/),
    undefined
  );
});

it('a valid confirmation alone leads to a signing request, with the key code gone', async () => {
  const view = await render(element());
  await confirmTransfer(view);
  expectKeyStays(view);
  expect(JSON.stringify(view.toJSON())).not.toContain('privatekey');
  expect(view.getByText('1. On your airgap device, tap Done')).toBeTruthy();
  expect(view.getByText(/says Missing Keys/)).toBeTruthy();
});

it.each<[string, (request: RemoteSignerRequest) => string, string | RegExp]>([
  ['the confirmation again', () => confirmation(), WRONG_ANSWER],
  [
    'the right transaction under another request id',
    (request) => respond('other', requested(request).signTxn(account.sk)),
    WRONG_ANSWER,
  ],
  [
    'another transaction under the right id',
    (request) => respond(request.id, selfPayment(1).signTxn(account.sk)),
    WRONG_ANSWER,
  ],
  [
    'the right transaction signed by another key',
    (request) =>
      respond(
        request.id,
        requested(request).signTxn(algosdk.generateAccount().sk)
      ),
    /does not match the expected signer/,
  ],
  [
    "another account's own transaction",
    (request) => {
      const other = algosdk.generateAccount();
      return respond(
        request.id,
        selfPayment(1, other.addr.toString()).signTxn(other.sk)
      );
    },
    /does not match expected signer/,
  ],
  [
    'a rejection',
    (request) =>
      RemoteSignerService.encodePayload({
        v: request.v,
        t: 'res',
        id: request.id,
        ts: Date.now(),
        ok: false,
        err: { c: 'REJECTED', m: 'Rejected on the device' },
      }),
    'Rejected on the device',
  ],
])('refuses %s', async (_name, build, message) => {
  const view = await render(element());
  const request = await confirmTransfer(view);
  await scanAnswer(view, build(request));
  expect(view.getByText(message)).toBeTruthy();
  expectKeyStays(view);
  await fireEvent.press(view.getByText('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(mockConvert).not.toHaveBeenCalled();
});

it.each(['Try Again', 'Get a New Code'])(
  '%s asks with a new request, and the old answer no longer counts',
  async (label) => {
    const view = await render(element());
    const first = await confirmTransfer(view);
    if (label === 'Try Again') await scanAnswer(view, confirmation());
    await fireEvent.press(view.getByText(label));
    const second = await shownRequest(view);
    expect(second.id).not.toBe(first.id);
    await scanAnswer(view, answer(first));
    expect(view.getByText(WRONG_ANSWER)).toBeTruthy();
    expectKeyStays(view);
  }
);

it('Start Over returns to the start and needs a new prompt and proof', async () => {
  const view = await render(element());
  const first = await confirmTransfer(view);
  await fireEvent.press(view.getByText('Start Over'));
  expect(view.getByText(CONTINUE)).toBeTruthy();
  expect(view.queryByTestId('qr')).toBeNull();
  expect(mockReveal).toHaveBeenCalledTimes(1);

  const second = await confirmTransfer(view);
  expect(mockReveal).toHaveBeenCalledTimes(2);
  expect(second.id).not.toBe(first.id);
  await scanAnswer(view, answer(first));
  expect(view.getByText(WRONG_ANSWER)).toBeTruthy();
  expectKeyStays(view);
});

const interruptions: [string, () => Promise<void>][] = [
  ['the background', background],
  [
    'a lock',
    async () => {
      await cover();
      await uncover();
    },
  ],
  [
    'the background and a lock on return',
    async () => {
      await background();
      await cover();
      await uncover();
    },
  ],
];

describe.each(interruptions)('%s during the proof', (_name, interrupt) => {
  it.each(['code', 'scanner'])(
    'keeps the request with the %s open, and its answer counts',
    async (open) => {
      const view = await render(element());
      const request = await confirmTransfer(view);
      if (open === 'scanner') {
        await fireEvent.press(view.getByText('Scan Signed Response'));
      }
      await interrupt();
      expect(await shownRequest(view)).toEqual(request);
      expectKeyStays(view);

      await scanAnswer(view, answer(request));
      await fireEvent.press(view.getByText(REMOVE));
      expect(await view.findByText('Transfer Complete')).toBeTruthy();
      expect(mockConvert).toHaveBeenCalledTimes(1);
      expect(mockReveal).toHaveBeenCalledTimes(1);
      expect(builds).toBe(1);
    }
  );

  it('keeps a refusal on screen', async () => {
    const view = await render(element());
    await confirmTransfer(view);
    await scanAnswer(view, confirmation());
    await interrupt();
    expect(view.getByText(WRONG_ANSWER)).toBeTruthy();
    expect(view.getByText('Try Again')).toBeTruthy();
    expectKeyStays(view);
  });
});

it.each(['code', 'scanner'])(
  'a cover hides the proof with the %s open',
  async (open) => {
    const view = await render(element());
    const [modal] = view.container.queryAll((node) => node.type === 'Modal');
    await act(async () => modal.props.onShow());
    await confirmTransfer(view);
    if (open === 'scanner') {
      await fireEvent.press(view.getByText('Scan Signed Response'));
    }
    await cover();
    expect(view.toJSON()).toBeNull();
  }
);

it.each<[string, (finish: () => Promise<void>) => Promise<void>]>([
  [
    'covered',
    async (finish) => {
      await cover();
      await finish();
      await uncover();
    },
  ],
  [
    'in the background',
    async (finish) => {
      await background();
      await finish();
    },
  ],
  [
    'in the background, before a lock on return',
    async (finish) => {
      await background();
      await finish();
      await cover();
      await uncover();
    },
  ],
])(
  'a check that finishes %s is dropped, and the answer can be scanned again',
  async (_name, interrupt) => {
    const view = await render(element());
    const request = await confirmTransfer(view);
    await interrupt(await startSlowCheck(view, answer(request)));
    expect(await shownRequest(view)).toEqual(request);
    expectKeyStays(view);
    await scanAnswer(view, answer(request));
    expect(view.getByText(REMOVE)).toBeTruthy();
  }
);

describe.each(interruptions)('%s in another step', (_name, interrupt) => {
  it('stops an export that is still at its prompt', async () => {
    let release!: (key: Uint8Array<ArrayBuffer>) => void;
    mockReveal.mockReturnValueOnce(
      new Promise((resolve) => (release = resolve))
    );
    const view = await render(element());
    await Promise.all([
      fireEvent.press(view.getByText(CONTINUE)),
      (async () => {
        await waitFor(() => expect(mockReveal).toHaveBeenCalledTimes(1));
        await interrupt();
        await act(async () => release(Uint8Array.from(mockSk)));
      })(),
    ]);
    expect(view.getByText(CONTINUE)).toBeTruthy();
    expectNoKeyCode(view);
  });

  it.each<[string, (view: View) => Promise<unknown>]>([
    ['the key code', async () => {}],
    [
      'the confirmation scanner',
      (view) => fireEvent.press(view.getByText('Scan Confirmation QR')),
    ],
    [
      'a refused confirmation',
      async (view) => {
        await fireEvent.press(view.getByText('Scan Confirmation QR'));
        await scan('not an answer');
      },
    ],
  ])('returns to the start from %s', async (_step, enter) => {
    const view = await render(element());
    await fireEvent.press(view.getByText(CONTINUE));
    await view.findByText('Scan Confirmation QR');
    expect(JSON.stringify(view.toJSON())).toContain('privatekey');
    await enter(view);
    await interrupt();
    expect(view.getByText(CONTINUE)).toBeTruthy();
    expectNoKeyCode(view);
    expect(builds).toBe(0);
  });

  it('returns to the start from the removal of the key', async () => {
    const view = await render(element());
    await scanAnswer(view, answer(await confirmTransfer(view)));
    expect(view.getByText(REMOVE)).toBeTruthy();
    await interrupt();
    expect(view.getByText(CONTINUE)).toBeTruthy();
    expectKeyStays(view);
  });
});

describe.each<[string, (view: View) => Promise<void>]>([
  [
    'network',
    (view) => {
      mockNetwork = NetworkId.ALGORAND_MAINNET;
      return view.rerender(element());
    },
  ],
  [
    'account',
    (view) => {
      const other = algosdk.generateAccount().addr.toString();
      return view.rerender(element({ id: 'acc-2', address: other }));
    },
  ],
])('another %s', (_name, change) => {
  it('drops the request, and its answer no longer counts', async () => {
    const view = await render(element());
    const first = await confirmTransfer(view);
    await fireEvent.press(view.getByText('Scan Signed Response'));
    const earlierScan = mockScan;
    await change(view);
    expect(view.getByText(CONTINUE)).toBeTruthy();
    await act(async () => void (await earlierScan(answer(first))));
    expect(view.getByText(CONTINUE)).toBeTruthy();

    mockNetwork = NET;
    await view.rerender(element());
    const second = await confirmTransfer(view);
    expect(second.id).not.toBe(first.id);
    await scanAnswer(view, answer(first));
    expect(view.getByText(WRONG_ANSWER)).toBeTruthy();
    expectKeyStays(view);
  });

  it('drops the proof', async () => {
    const view = await render(element());
    await scanAnswer(view, answer(await confirmTransfer(view)));
    expect(view.getByText(REMOVE)).toBeTruthy();
    await change(view);
    expect(view.getByText(CONTINUE)).toBeTruthy();
    expectKeyStays(view);
  });
});

it('an answer that reaches the scanner of an earlier run is refused', async () => {
  const view = await render(element());
  const first = await confirmTransfer(view);
  await fireEvent.press(view.getByText('Scan Signed Response'));
  const earlierScan = mockScan;
  await fireEvent.press(view.getByText('Back to QR Code'));
  await fireEvent.press(view.getByText('Start Over'));
  await confirmTransfer(view);
  await act(async () => void (await earlierScan(answer(first))));
  expect(view.getByText(WRONG_ANSWER)).toBeTruthy();
  expectKeyStays(view);
});

it('builds one request, on entering the proof', async () => {
  const view = await render(element());
  await fireEvent.press(view.getByText(CONTINUE));
  await fireEvent.press(await view.findByText('Scan Confirmation QR'));
  expect(builds).toBe(0);
  await scan(confirmation());
  const request = await shownRequest(view);
  await view.rerender(element());
  expect(await shownRequest(view)).toEqual(request);
  expect(builds).toBe(1);
});

it('a proof from an earlier run does not carry over', async () => {
  const view = await render(element());
  await scanAnswer(view, answer(await confirmTransfer(view)));
  expect(view.getByText(REMOVE)).toBeTruthy();
  await background();
  expect(view.getByText(CONTINUE)).toBeTruthy();
  await confirmTransfer(view);
  expectKeyStays(view);
});

it('closing the flow during the proof keeps the key', async () => {
  const view = await render(element());
  await confirmTransfer(view);
  await fireEvent.press(view.getByLabelText('Close'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expectKeyStays(view);
});

it('a custom network is refused before the key is read', async () => {
  jest
    .spyOn(networkConfig, 'findNetworkConfig')
    .mockReturnValue({ ...config, kind: 'custom' });
  const view = await render(element());
  await fireEvent.press(view.getByText(CONTINUE));
  expect(
    view.getByText(/Airgap signing isn't available on custom networks/)
  ).toBeTruthy();
  expect(view.queryByTestId('qr')).toBeNull();
  expect(mockReveal).not.toHaveBeenCalled();
});
