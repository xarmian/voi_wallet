// The airgap signing route: a paired airgap account signs by QR, for itself and
// for every account rekeyed to it, and the two answers about who signs
// (resolveSigningRoute and getSigningInfo) agree for every kind of authority.
// The wallet store's strict rekey read is the real one.

const mockGetCurrentWallet = jest.fn();
const mockStorageGetPrivateKey = jest.fn();
const mockProbeSecretPresence = jest.fn();
const mockGetAccountRekeyInfo = jest.fn();
const mockGetConnectedDevice = jest.fn();
const mockGetDevices = jest.fn();
const mockLedgerConnect = jest.fn();
const mockLedgerSignTransaction = jest.fn();
const mockLedgerVerifyApp = jest.fn();

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockStorageGetPrivateKey(...args),
    probeSecretPresenceStrict: (...args: unknown[]) =>
      mockProbeSecretPresence(...args),
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: (...args: unknown[]) =>
        mockGetAccountRekeyInfo(...args),
    }),
  },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: async () => true,
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {
    signTransaction: (...args: unknown[]) => mockLedgerSignTransaction(...args),
    verifyApp: (...args: unknown[]) => mockLedgerVerifyApp(...args),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => mockGetConnectedDevice(),
    getDevices: () => mockGetDevices(),
    connect: (...args: unknown[]) => mockLedgerConnect(...args),
    on: () => () => {},
    off: () => {},
  },
}));

import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import { useWalletStore } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import {
  AccountType,
  RemoteSignerRequiredError,
  type AccountMetadata,
} from '@/types/wallet';
import { SecureKeyManager } from '../keyManager';

const NET = NetworkId.VOI_MAINNET;
const SENDER = makeAccount('airgap-route:sender').addr;
const AUTH = makeAccount('airgap-route:authority').addr;
const DEVICE = 'known-device';

/** Extra fields each record type needs here. */
const extras: Partial<Record<AccountType, object>> = {
  [AccountType.LEDGER]: { deviceId: DEVICE, derivationIndex: 0 },
  [AccountType.REMOTE_SIGNER]: { signerDeviceId: 'phone-1' },
  [AccountType.FALCON]: { scheme: 'f1', salt: 0 },
};
const record = (id: string, address: string, type: AccountType) =>
  ({ id, address, type, label: id, ...extras[type] }) as AccountMetadata;

/** The wallet as the service reads it, and the same records in the store. */
function setWallet(accounts: AccountMetadata[]) {
  mockGetCurrentWallet.mockResolvedValue({ accounts });
  useWalletStore.setState({ wallet: { accounts } as never });
}

let rekeyedTo: Record<string, string>;
/** The accounts whose own key this device holds. */
let heldKeys: string[];

beforeEach(() => {
  rekeyedTo = {};
  heldKeys = [];
  mockGetAccountRekeyInfo.mockImplementation(async (address: string) =>
    rekeyedTo[address]
      ? { isRekeyed: true, authAddress: rekeyedTo[address] }
      : { isRekeyed: false }
  );
  mockProbeSecretPresence.mockImplementation(async (id: string) =>
    heldKeys.includes(id)
  );
  mockGetConnectedDevice.mockReturnValue(null);
  mockGetDevices.mockReturnValue([{ id: DEVICE }]);
});

afterEach(() => {
  // Nothing in this file may read a key or use a Ledger.
  expect(mockStorageGetPrivateKey).not.toHaveBeenCalled();
  expect(mockLedgerConnect).not.toHaveBeenCalled();
  expect(mockLedgerVerifyApp).not.toHaveBeenCalled();
  expect(mockLedgerSignTransaction).not.toHaveBeenCalled();
  useWalletStore.setState({ wallet: null });
});

/** Both answers for `address`, in the same shape. */
async function answers(address: string) {
  const route = await SecureKeyManager.resolveSigningRoute(address, NET);
  const info = await SecureKeyManager.getSigningInfo(address, NET);
  return {
    kind: route.kind,
    routeSigns: route.kind !== 'unavailable',
    routeAddress:
      route.kind === 'ledger'
        ? route.signerAddress
        : route.kind === 'unavailable'
          ? undefined
          : route.signingAddress,
    infoSigns: info.canSign,
    infoAddress: info.signingAddress,
    infoAccountId: info.signingAccountId,
    scheme: info.scheme,
  };
}

const { STANDARD, REKEYED, LEDGER, REMOTE_SIGNER, FALCON, WATCH } = AccountType;

describe('resolveSigningRoute and getSigningInfo agree', () => {
  type Authority = {
    type: AccountType | undefined;
    kind: string;
    held?: boolean;
    scheme?: string;
  };
  const authorities: [string, Authority][] = [
    ['an own key', { type: STANDARD, kind: 'software' }],
    ['a retained REKEYED key', { type: REKEYED, kind: 'software', held: true }],
    ['a REKEYED record with no key', { type: REKEYED, kind: 'unavailable' }],
    ['a Ledger with a known device', { type: LEDGER, kind: 'ledger' }],
    ['an airgap account', { type: REMOTE_SIGNER, kind: 'remote-signer' }],
    [
      'a post-quantum account',
      { type: FALCON, kind: 'falcon', scheme: 'falcon' },
    ],
    ['a watch account', { type: WATCH, kind: 'unavailable' }],
    ['an address that is not here', { type: undefined, kind: 'unavailable' }],
  ];
  const cases = (['same case', 'different case'] as const).flatMap((spelling) =>
    authorities.map(([name, authority]) => [name, spelling, authority] as const)
  );

  it.each(cases)('rekeyed to %s, %s', async (_name, spelling, authority) => {
    const { type, kind, held, scheme } = authority;
    const address = spelling === 'same case' ? AUTH : AUTH.toLowerCase();
    if (held) heldKeys = ['authority'];
    rekeyedTo = { [SENDER]: AUTH };
    setWallet([
      record('sender', SENDER, WATCH),
      ...(type ? [record('authority', address, type)] : []),
    ]);
    const got = await answers(SENDER);
    expect(got.kind).toBe(kind);
    expect(got.infoSigns).toBe(got.routeSigns);
    if (got.routeSigns) {
      expect(got.routeAddress?.toUpperCase()).toBe(AUTH);
      expect(got.infoAddress).toBe(got.routeAddress);
      expect(got.infoAccountId).toBe('authority');
      expect(got.scheme).toBe(scheme ?? 'ed25519');
    }
  });

  it.each(
    authorities.filter(
      ([, { type, held }]) => type && (type !== REKEYED || held)
    )
  )('not rekeyed, as %s', async (_name, { type, kind, held, scheme }) => {
    if (held) heldKeys = ['authority'];
    setWallet([record('authority', AUTH, type!)]);
    const got = await answers(AUTH);
    expect(got.kind).toBe(kind);
    expect(got.infoSigns).toBe(got.routeSigns);
    if (got.routeSigns) {
      expect(got.routeAddress).toBe(AUTH);
      expect(got.infoAddress).toBe(AUTH);
      expect(got.infoAccountId).toBe('authority');
      expect(got.scheme).toBe(scheme ?? 'ed25519');
    }
  });

  // Named exception 1: getSigningInfo wants a device it can reach now; the
  // route only says which device signs, and signing then waits for it.
  it('except for a Ledger with no known device', async () => {
    mockGetDevices.mockReturnValue([]);
    rekeyedTo = { [SENDER]: AUTH };
    setWallet([
      record('sender', SENDER, WATCH),
      record('authority', AUTH, LEDGER),
    ]);
    expect(await answers(SENDER)).toMatchObject({
      kind: 'ledger',
      infoSigns: false,
      routeAddress: AUTH,
      infoAddress: AUTH,
      infoAccountId: 'authority',
    });
  });

  // Named exception 2: both say yes here, but validateRequest refuses the
  // account by its type, so nothing signs. The app doesn't offer this rekey.
  it('an airgap account rekeyed to a key on this phone reads as signing in both', async () => {
    rekeyedTo = { [SENDER]: AUTH };
    setWallet([
      record('sender', SENDER, REMOTE_SIGNER),
      record('authority', AUTH, STANDARD),
    ]);
    expect(await answers(SENDER)).toMatchObject({
      kind: 'software',
      infoSigns: true,
      routeAddress: AUTH,
      infoAddress: AUTH,
      infoAccountId: 'authority',
    });
  });

  // Not about airgap signers, and older than their route: a REKEYED record
  // whose key is gone, on a network where it isn't rekeyed. The route names its
  // address without looking for the key, and the key read then fails.
  it('a REKEYED record with no key, not rekeyed, reads as signing in the route only', async () => {
    setWallet([record('authority', AUTH, REKEYED)]);
    expect(await answers(AUTH)).toMatchObject({
      kind: 'software',
      infoSigns: false,
      infoAccountId: undefined,
    });
  });

  // The wallet refuses to add an address twice, so this is the lookup's order
  // and not a state a user reaches.
  it.each([
    ['post-quantum', [REMOTE_SIGNER, STANDARD, LEDGER, FALCON], 'falcon'],
    ['Ledger', [REMOTE_SIGNER, STANDARD, LEDGER], 'ledger'],
    ['own key', [REMOTE_SIGNER, STANDARD], 'software'],
  ] as const)(
    'with several records at the authority, the %s one is first in both',
    async (_name, types, kind) => {
      rekeyedTo = { [SENDER]: AUTH };
      setWallet([
        record('sender', SENDER, WATCH),
        ...types.map((type) => record(type, AUTH, type)),
      ]);
      const got = await answers(SENDER);
      expect(got.kind).toBe(kind);
      expect(got.infoSigns).toBe(true);
      expect(got.infoAccountId).toBe(types[types.length - 1]);
    }
  );
});

describe('the airgap route', () => {
  it('names the account itself when it is not rekeyed', async () => {
    setWallet([record('airgap', AUTH, REMOTE_SIGNER)]);
    await expect(
      SecureKeyManager.resolveSigningRoute(AUTH, NET)
    ).resolves.toEqual({ kind: 'remote-signer', signingAddress: AUTH });
  });

  it('names the airgap account another one is rekeyed to', async () => {
    rekeyedTo = { [SENDER]: AUTH };
    setWallet([
      record('sender', SENDER, STANDARD),
      record('airgap', AUTH, REMOTE_SIGNER),
    ]);
    await expect(
      SecureKeyManager.resolveSigningRoute(SENDER, NET)
    ).resolves.toEqual({
      kind: 'remote-signer',
      signingAddress: AUTH,
      rekeyedTo: AUTH,
    });
  });
});

describe('signTransaction refuses the airgap route', () => {
  // The account's own key, and its own Ledger, are here in every case.
  const sign = async (type: AccountType) => {
    heldKeys = ['sender'];
    mockGetConnectedDevice.mockReturnValue({ id: DEVICE });
    setWallet([
      record('sender', SENDER, type),
      record('airgap', AUTH, REMOTE_SIGNER),
    ]);
    const error = await SecureKeyManager.signTransaction(
      paymentTxn(SENDER),
      SENDER,
      '123456',
      NET
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RemoteSignerRequiredError);
    expect(error).toMatchObject({
      code: 'REMOTE_SIGNER_REQUIRED',
      accountAddress: SENDER,
    });
  };

  it('for an airgap account', () => sign(REMOTE_SIGNER));

  it.each([STANDARD, REKEYED, WATCH, LEDGER])(
    'for a %s account rekeyed to one, with nothing read',
    (type) => {
      rekeyedTo = { [SENDER]: AUTH };
      return sign(type);
    }
  );
});
