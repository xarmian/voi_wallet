/**
 * The application info screen: node reads that never answer, and the box,
 * global and local values a link asks for. The answers are real algosdk
 * models, whose ids and uints are bigints and whose keys are bytes.
 */
import React from 'react';
import algosdk, { indexerModels } from 'algosdk';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { encodeBase64Url } from '@/utils/arc0090Uri';
import AppInfoModal from '../AppInfoModal';

const APP_ID = 123;
const ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(7));
const TEXT = 'The network request timed out';
const LIMIT = 15_000;

let mockParams: Record<string, unknown>;
const mockApplicationRead = jest.fn();
const mockAccountRead = jest.fn();
const mockBoxRead = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), canGoBack: () => true }),
  useRoute: () => ({ params: mockParams }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/services/network/ensureActiveNetwork', () => ({
  ensureActiveNetwork: jest.fn(),
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getIndexerClient: () => ({
        lookupApplications: () => ({ do: () => mockApplicationRead() }),
        lookupAccountByID: () => ({ do: () => mockAccountRead() }),
      }),
      getAlgodClient: () => ({
        getApplicationBoxByName: () => ({ do: () => mockBoxRead() }),
      }),
    }),
  },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: (create: (theme: unknown) => unknown) =>
    create(require('@/constants/themes').lightTheme),
  useThemeColors: () => require('@/constants/themes').lightTheme.colors,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) =>
    require('react').createElement(
      require('react-native').View,
      { testID: 'card' },
      children
    ),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

const bytes = (text: string) => new TextEncoder().encode(text);
const never = () => new Promise<never>(() => {});

const uintEntry = (key: Uint8Array, uint: bigint) =>
  new indexerModels.TealKeyValue({
    key,
    value: new indexerModels.TealValue({
      type: 2,
      uint,
      bytes: new Uint8Array(),
    }),
  });
const byteEntry = (key: Uint8Array, value: string) =>
  new indexerModels.TealKeyValue({
    key,
    value: new indexerModels.TealValue({
      type: 1,
      uint: 0n,
      bytes: bytes(value),
    }),
  });

const application = (globalState?: indexerModels.TealKeyValue[]) =>
  new indexerModels.ApplicationResponse({
    currentRound: 1n,
    application: new indexerModels.Application({
      id: BigInt(APP_ID),
      params: new indexerModels.ApplicationParams({
        approvalProgram: new Uint8Array(),
        clearStateProgram: new Uint8Array(),
        creator: ADDRESS,
        globalState,
      }),
    }),
  });

const localState = (id: bigint, keyValue?: indexerModels.TealKeyValue[]) =>
  new indexerModels.ApplicationLocalState({
    id,
    schema: new indexerModels.ApplicationStateSchema({
      numByteSlice: 1,
      numUint: 1,
    }),
    keyValue,
  });

/** What lookupAccountByID answers; the screen reads only appsLocalState. */
const account = (appsLocalState?: indexerModels.ApplicationLocalState[]) => ({
  account: { appsLocalState },
});

const flush = () => act(async () => {});
const advance = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

async function open(queryParams?: Record<string, string>) {
  mockParams = { appId: APP_ID, queryParams };
  const view = await render(<AppInfoModal />);
  await flush();
  return view;
}
type View = Awaited<ReturnType<typeof open>>;

/** The card with this title; the state preview repeats some of its values. */
function card(view: View, title: string) {
  const found = view
    .getAllByTestId('card')
    .find((node) => within(node).queryByText(title));
  if (!found) throw new Error(`No card titled ${title}`);
  return within(found);
}
const box = (view: View) => card(view, 'Box Value');
const global = (view: View) => card(view, 'Global State Value');
const local = (view: View) => card(view, 'Local State Value');

const localLink = (key: Uint8Array) => ({
  local: encodeBase64Url(key),
  algorandaddress: ADDRESS,
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockApplicationRead.mockReset().mockResolvedValue(application());
  mockAccountRead.mockReset().mockResolvedValue(account([]));
  mockBoxRead.mockReset().mockResolvedValue({ value: bytes('boxed') });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('a node that never answers', () => {
  it('the application read ends in the error screen, and Retry works', async () => {
    mockApplicationRead.mockImplementationOnce(never);
    const view = await open();
    await advance(LIMIT - 1);
    expect(view.getByText('Loading application info...')).toBeTruthy();
    await advance(1);
    expect(view.getByText('Failed to Load')).toBeTruthy();
    expect(view.getByText(TEXT)).toBeTruthy();

    await fireEvent.press(view.getByText('Retry'));
    await flush();
    expect(view.getByText(`App #${APP_ID}`)).toBeTruthy();
    expect(view.queryByText('Failed to Load')).toBeNull();
  });

  it('the box read ends in its own card, beside the local value', async () => {
    mockBoxRead.mockImplementation(never);
    mockAccountRead.mockResolvedValue(
      account([localState(BigInt(APP_ID), [byteEntry(bytes('k'), 'mine')])])
    );
    const view = await open({
      box: encodeBase64Url(bytes('b')),
      ...localLink(bytes('k')),
    });
    await advance(LIMIT - 1);
    expect(view.getByText('Loading application info...')).toBeTruthy();
    await advance(1);
    expect(box(view).getByText(`Error: ${TEXT}`)).toBeTruthy();
    expect(local(view).getByText('"mine"')).toBeTruthy();
  });

  it('the account read ends in its own card, beside the box value', async () => {
    mockAccountRead.mockImplementation(never);
    const view = await open({
      box: encodeBase64Url(bytes('b')),
      ...localLink(bytes('k')),
    });
    await advance(LIMIT - 1);
    expect(view.getByText('Loading application info...')).toBeTruthy();
    await advance(1);
    expect(local(view).getByText(`"Error: ${TEXT}"`)).toBeTruthy();
    expect(box(view).getByText('boxed')).toBeTruthy();
  });

  it('costs two limits at most: the box and the account are read together', async () => {
    mockApplicationRead.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve(application([uintEntry(bytes('g'), 5n)])),
            LIMIT - 1
          )
        )
    );
    mockBoxRead.mockImplementation(never);
    mockAccountRead.mockImplementation(never);
    const view = await open({
      box: encodeBase64Url(bytes('b')),
      global: encodeBase64Url(bytes('g')),
      ...localLink(bytes('k')),
    });
    await advance(LIMIT - 1);
    await advance(LIMIT);
    expect(box(view).getByText(`Error: ${TEXT}`)).toBeTruthy();
    expect(local(view).getByText(`"Error: ${TEXT}"`)).toBeTruthy();
    expect(global(view).getByText('5')).toBeTruthy();
  });
});

describe('a global value a link asks for', () => {
  const MAX_UINT64 = 18446744073709551615n;

  it.each([
    ['uint', uintEntry(bytes('key'), MAX_UINT64), '18446744073709551615'],
    ['byte', byteEntry(bytes('key'), 'hello'), '"hello"'],
  ])('shows a %s value on the first load', async (_type, entry, shown) => {
    mockApplicationRead.mockResolvedValue(application([entry]));
    const view = await open({ global: encodeBase64Url(bytes('key')) });
    expect(mockApplicationRead).toHaveBeenCalledTimes(1);
    expect(global(view).getByText(shown)).toBeTruthy();
  });

  it.each([
    ['the key is absent', [uintEntry(bytes('other'), 1n)]],
    ['the application has no global state', undefined],
  ])('reads Not found when %s', async (_case, state) => {
    mockApplicationRead.mockResolvedValue(application(state));
    const view = await open({ global: encodeBase64Url(bytes('key')) });
    expect(global(view).getByText('"Not found"')).toBeTruthy();
  });
});

describe('a local value a link asks for', () => {
  it.each([
    ['uint', uintEntry(bytes('key'), 42n), '42'],
    ['byte', byteEntry(bytes('key'), 'hello'), '"hello"'],
  ])('shows a %s value for an opted-in account', async (_t, entry, shown) => {
    mockAccountRead.mockResolvedValue(
      account([localState(9n), localState(BigInt(APP_ID), [entry])])
    );
    const view = await open(localLink(bytes('key')));
    expect(local(view).getByText(shown)).toBeTruthy();
  });

  it('says so when the account has not opted in', async () => {
    mockAccountRead.mockResolvedValue(account([localState(9n)]));
    const view = await open(localLink(bytes('key')));
    expect(
      local(view).getByText('"Account has not opted into this app"')
    ).toBeTruthy();
  });

  it('says so when the key is not in the local state', async () => {
    mockAccountRead.mockResolvedValue(account([localState(BigInt(APP_ID))]));
    const view = await open(localLink(bytes('key')));
    expect(
      local(view).getByText('"Key not found in local state"')
    ).toBeTruthy();
  });
});

describe('two binary keys that decode to the same text', () => {
  const FIRST = new Uint8Array([0xfe]);
  const SECOND = new Uint8Array([0xff]);
  const state = [uintEntry(FIRST, 1n), uintEntry(SECOND, 2n)];

  it.each([
    [FIRST, '1'],
    [SECOND, '2'],
  ])('each give their own value: %p', async (key, shown) => {
    expect(new TextDecoder().decode(FIRST)).toBe(
      new TextDecoder().decode(SECOND)
    );
    mockApplicationRead.mockResolvedValue(application(state));
    mockAccountRead.mockResolvedValue(
      account([localState(BigInt(APP_ID), state)])
    );
    const view = await open({
      global: encodeBase64Url(key),
      ...localLink(key),
    });
    expect(global(view).getByText(shown)).toBeTruthy();
    expect(local(view).getByText(shown)).toBeTruthy();
  });
});
