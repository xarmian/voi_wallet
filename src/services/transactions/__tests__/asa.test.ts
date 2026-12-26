/**
 * TASK-425: ASA opt-in and opt-out sign on the network they build and submit
 * on, not the app's active network. Given no network, they use the active one.
 */
import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';

jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signTransaction: jest.fn(),
    resolveSigningRoute: jest.fn(),
  },
}));

import { NetworkService } from '@/services/network';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import {
  buildAsaOptInTransaction,
  buildAsaOptOutTransaction,
  submitAsaOptIn,
  submitAsaOptOut,
  validateAsaOptIn,
  validateAsaOptOut,
} from '../asa';

const mockGetInstance = NetworkService.getInstance as unknown as jest.Mock;
const mockSignTransaction =
  SecureKeyManager.signTransaction as unknown as jest.Mock;
const mockResolveRoute = jest.mocked(SecureKeyManager.resolveSigningRoute);

const ADDRESS = algosdk.generateAccount().addr.toString();
const ASSET_ID = 31566704;
const CREATOR = algosdk.generateAccount().addr.toString();
const NOT_EMPTY =
  'You still have some of this asset. Send it to another account first, then remove it.';

function serviceWith(assets: { assetId: number; amount: number | bigint }[]) {
  return {
    getAlgodClient: () => ({
      accountInformation: () => ({
        do: async () => ({ amount: 10_000_000, minBalance: 100_000, assets }),
      }),
      getAssetByID: () => ({
        do: async () => ({ params: { creator: CREATOR } }),
      }),
    }),
    getSuggestedParams: jest.fn().mockResolvedValue({
      fee: 1000,
      firstValid: 1,
      lastValid: 1001,
      genesisID: 'mainnet-v1.0',
      genesisHash: new Uint8Array(32),
      flatFee: true,
      minFee: 1000,
    }),
    submitTransaction: jest.fn().mockResolvedValue({ txId: 'TXID' }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSignTransaction.mockResolvedValue(new Uint8Array([1]));
  // An ed25519 signer: the builders resolve the fee scheme from it.
  mockResolveRoute.mockImplementation(async (address) => ({
    kind: 'software',
    signingAddress: address,
  }));
});

describe('ASA opt-in/opt-out signing network (TASK-425)', () => {
  // They sign only on the active network: Algorand is active here.
  beforeEach(() => {
    setActiveNetworkResolver(() => NetworkId.ALGORAND_MAINNET);
  });
  afterEach(() => {
    setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
  });

  it('opt-in signs on its own network', async () => {
    mockGetInstance.mockReturnValue(serviceWith([]));

    await submitAsaOptIn(ASSET_ID, ADDRESS, NetworkId.ALGORAND_MAINNET, '1234');

    expect(mockGetInstance).toHaveBeenCalledWith(NetworkId.ALGORAND_MAINNET);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][1]).toBe(ADDRESS);
    expect(mockSignTransaction.mock.calls[0][3]).toBe(
      NetworkId.ALGORAND_MAINNET
    );
  });

  it('opt-out signs on its own network', async () => {
    mockGetInstance.mockReturnValue(
      serviceWith([{ assetId: ASSET_ID, amount: 0 }])
    );

    await submitAsaOptOut(
      ASSET_ID,
      ADDRESS,
      NetworkId.ALGORAND_MAINNET,
      '1234'
    );

    expect(mockGetInstance).toHaveBeenCalledWith(NetworkId.ALGORAND_MAINNET);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
    expect(mockSignTransaction.mock.calls[0][1]).toBe(ADDRESS);
    expect(mockSignTransaction.mock.calls[0][3]).toBe(
      NetworkId.ALGORAND_MAINNET
    );
  });
});

describe('ASA opt-in/opt-out with no network given', () => {
  afterEach(() => {
    setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
  });

  it('builds and validates on the active network', async () => {
    setActiveNetworkResolver(() => NetworkId.ALGORAND_MAINNET);
    mockGetInstance.mockReturnValue(
      serviceWith([{ assetId: ASSET_ID, amount: 0 }])
    );

    await buildAsaOptInTransaction({ assetId: ASSET_ID, from: ADDRESS });
    await buildAsaOptOutTransaction({ assetId: ASSET_ID, from: ADDRESS });
    await validateAsaOptIn(ADDRESS, ASSET_ID);
    await validateAsaOptOut(ADDRESS, ASSET_ID);

    expect(mockGetInstance.mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const [networkId] of mockGetInstance.mock.calls) {
      expect(networkId).toBe(NetworkId.ALGORAND_MAINNET);
    }
  });
});

describe('ASA opt-out closes to the account itself', () => {
  const NET = NetworkId.VOI_MAINNET;
  const accountRead = jest.fn();
  const assetRead = jest.fn();
  let service: ReturnType<typeof serviceWith>;

  const holding = (amount: number | bigint) => ({
    amount: 10_000_000n,
    minBalance: 100_000n,
    assets: [{ assetId: BigInt(ASSET_ID), amount }],
  });
  const build = () =>
    buildAsaOptOutTransaction({
      assetId: ASSET_ID,
      from: ADDRESS,
      networkId: NET,
    });

  beforeEach(() => {
    accountRead.mockReset();
    assetRead.mockReset().mockResolvedValue({ params: { creator: CREATOR } });
    service = {
      ...serviceWith([]),
      getAlgodClient: () => ({
        accountInformation: () => ({ do: accountRead }),
        getAssetByID: () => ({ do: assetRead }),
      }),
    };
    mockGetInstance.mockReturnValue(service);
  });

  it.each([0, 0n])(
    'builds a zero transfer from, to and closing to the account (balance %p)',
    async (amount) => {
      accountRead.mockResolvedValue(holding(amount));

      const txn = await build();

      expect(txn.sender.toString()).toBe(ADDRESS);
      expect(txn.assetTransfer?.receiver.toString()).toBe(ADDRESS);
      expect(txn.assetTransfer?.closeRemainderTo?.toString()).toBe(ADDRESS);
      expect(txn.assetTransfer?.amount).toBe(0n);
      expect(txn.assetTransfer?.assetIndex).toBe(BigInt(ASSET_ID));
      expect(assetRead).not.toHaveBeenCalled();
    }
  );

  it.each([1, 25n, 2n ** 64n - 1n])(
    'the check and the builder refuse a balance of %p',
    async (amount) => {
      accountRead.mockResolvedValue(holding(amount));

      await expect(validateAsaOptOut(ADDRESS, ASSET_ID, NET)).resolves.toEqual({
        valid: false,
        error: NOT_EMPTY,
      });
      await expect(build()).rejects.toThrow(new Error(NOT_EMPTY));
    }
  );

  it('the builder refuses an account that is not opted in', async () => {
    accountRead.mockResolvedValue({ ...holding(0n), assets: [] });
    await expect(build()).rejects.toThrow(
      `Account is not opted into asset ${ASSET_ID}`
    );
  });

  it('signs nothing when tokens arrive between the check and the build', async () => {
    accountRead
      .mockResolvedValueOnce(holding(0n))
      .mockResolvedValueOnce(holding(25n));

    await expect(
      submitAsaOptOut(ASSET_ID, ADDRESS, NET, '1234')
    ).rejects.toThrow(new Error(NOT_EMPTY));

    expect(accountRead).toHaveBeenCalledTimes(2);
    expect(mockSignTransaction).not.toHaveBeenCalled();
    expect(service.submitTransaction).not.toHaveBeenCalled();
  });
});

describe('ASA opt-in with too little balance', () => {
  const short = () => ({
    getAlgodClient: () => ({
      accountInformation: () => ({
        do: async () => ({ amount: 150_000, minBalance: 100_000, assets: [] }),
      }),
    }),
  });

  afterEach(() => {
    setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
  });

  it.each([
    [NetworkId.ALGORAND_MAINNET, 'ALGO'],
    [NetworkId.VOI_MAINNET, 'VOI'],
  ])('names the native token of %s', async (networkId, token) => {
    mockGetInstance.mockReturnValue(short());
    const result = await validateAsaOptIn(ADDRESS, ASSET_ID, networkId);
    expect(result.valid).toBe(false);
    expect(result.error).toBe(
      `Insufficient balance for opt-in. Need 0.1 ${token} for minimum balance requirement`
    );
  });

  it('names the active network token when given no network', async () => {
    setActiveNetworkResolver(() => NetworkId.ALGORAND_MAINNET);
    mockGetInstance.mockReturnValue(short());
    const result = await validateAsaOptIn(ADDRESS, ASSET_ID);
    expect(result.error).toContain('Need 0.1 ALGO for');
  });
});

describe('an account an airgap signer signs for', () => {
  const error =
    "Adding or removing assets isn't available for air-gapped accounts yet.";
  const NET = NetworkId.VOI_MAINNET;

  // The screens validate before they ask for the PIN.
  it.each([
    ['opt-in', validateAsaOptIn, submitAsaOptIn, []],
    [
      'opt-out',
      validateAsaOptOut,
      submitAsaOptOut,
      [{ assetId: ASSET_ID, amount: 0 }],
    ],
  ])(
    'is refused before anything is signed: %s',
    async (_name, validate, submit, assets) => {
      mockGetInstance.mockReturnValue(serviceWith(assets));
      mockResolveRoute.mockResolvedValue({
        kind: 'remote-signer',
        signingAddress: CREATOR,
        rekeyedTo: CREATOR,
      });
      await expect(validate(ADDRESS, ASSET_ID, NET)).resolves.toEqual({
        valid: false,
        error,
      });
      expect(mockResolveRoute).toHaveBeenLastCalledWith(ADDRESS, NET);
      await expect(submit(ASSET_ID, ADDRESS, NET, '1234')).rejects.toThrow(
        error
      );
      expect(mockSignTransaction).not.toHaveBeenCalled();
    }
  );
});
