/**
 * A node that accepts a request and never answers: every read behind an ASA
 * opt-in or opt-out settles at the limit, and nothing is signed or submitted.
 */
import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';

jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signTransaction: jest.fn(),
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
  },
}));

import { NetworkService } from '@/services/network';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { mapError } from '@/utils/errorMapping';
import {
  buildAsaOptOutTransaction,
  submitAsaOptIn,
  submitAsaOptOut,
  validateAsaOptIn,
  validateAsaOptOut,
} from '../asa';

const NET = NetworkId.VOI_MAINNET;
const ADDRESS = algosdk.generateAccount().addr.toString();
const CREATOR = algosdk.generateAccount().addr.toString();
const ASSET_ID = 31566704;
const TEXT = 'The network request timed out';

const never = () => new Promise<never>(() => {});
const account = async () => ({
  amount: 10_000_000n,
  minBalance: 100_000n,
  assets: [{ assetId: BigInt(ASSET_ID), amount: 0n }],
});

const accountRead = jest.fn();
const assetRead = jest.fn();
const submitTransaction = jest.fn();

/** Still pending 1 ms before the limit, settled at it. */
async function settlesAtTheLimit<T>(
  run: () => Promise<T>
): Promise<{ value?: T; error?: Error }> {
  let outcome: { value?: T; error?: Error } | undefined;
  run().then(
    (value) => (outcome = { value }),
    (error) => (outcome = { error })
  );
  await jest.advanceTimersByTimeAsync(14_999);
  expect(outcome).toBeUndefined();
  await jest.advanceTimersByTimeAsync(1);
  expect(outcome).toBeDefined();
  expect(jest.getTimerCount()).toBe(0);
  return outcome!;
}

beforeEach(() => {
  jest.useFakeTimers();
  setActiveNetworkResolver(() => NET);
  accountRead.mockImplementation(never);
  assetRead.mockImplementation(never);
  jest.mocked(NetworkService.getInstance).mockReturnValue({
    getAlgodClient: () => ({
      accountInformation: () => ({ do: accountRead }),
      getAssetByID: () => ({ do: assetRead }),
    }),
    getSuggestedParams: async () => ({
      fee: 1000,
      firstValid: 1,
      lastValid: 1001,
      genesisID: 'voimain-v1.0',
      genesisHash: new Uint8Array(32),
      flatFee: true,
      minFee: 1000,
    }),
    submitTransaction,
  } as unknown as NetworkService);
});
afterEach(() => jest.useRealTimers());

const optOut = (creator?: string) =>
  buildAsaOptOutTransaction({
    assetId: ASSET_ID,
    from: ADDRESS,
    networkId: NET,
    creator,
  });

it('building an opt-out rejects when the asset read never answers', async () => {
  const { error } = await settlesAtTheLimit(() => optOut());
  expect(assetRead).toHaveBeenCalledTimes(1);
  expect(accountRead).not.toHaveBeenCalled();
  expect(error?.message).toBe(TEXT);
});

it('building an opt-out rejects when the account read never answers', async () => {
  const { error } = await settlesAtTheLimit(() => optOut(CREATOR));
  expect(accountRead).toHaveBeenCalledTimes(1);
  expect(error?.message).toBe(TEXT);
});

it.each([
  ['opt-in', validateAsaOptIn],
  ['opt-out', validateAsaOptOut],
])('validating an %s is refused with the text', async (name, validate) => {
  const { value } = await settlesAtTheLimit<{ valid: boolean; error?: string }>(
    () => validate(ADDRESS, ASSET_ID, NET)
  );
  expect(value).toEqual({
    valid: false,
    error: `Failed to validate ${name}: ${TEXT}`,
  });
});

describe('submitting signs and sends nothing', () => {
  afterEach(() => {
    expect(SecureKeyManager.signTransaction).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['opt-in', submitAsaOptIn],
    ['opt-out', submitAsaOptOut],
  ])('when the check of an %s times out', async (name, submit) => {
    const { error } = await settlesAtTheLimit(() =>
      submit(ASSET_ID, ADDRESS, NET, '1234')
    );
    expect(error?.message).toBe(`Failed to validate ${name}: ${TEXT}`);
    expect(mapError(error).type).toBe('timeout');
  });

  it('when the asset read of an opt-out times out', async () => {
    accountRead.mockImplementation(account);
    const { error } = await settlesAtTheLimit(() =>
      submitAsaOptOut(ASSET_ID, ADDRESS, NET, '1234')
    );
    expect(assetRead).toHaveBeenCalledTimes(1);
    expect(error?.message).toBe(TEXT);
  });

  it('when the second account read of an opt-out times out', async () => {
    accountRead.mockImplementationOnce(account);
    assetRead.mockImplementation(async () => ({
      params: { creator: CREATOR },
    }));
    const { error } = await settlesAtTheLimit(() =>
      submitAsaOptOut(ASSET_ID, ADDRESS, NET, '1234')
    );
    expect(accountRead).toHaveBeenCalledTimes(2);
    expect(error?.message).toBe(TEXT);
  });
});
