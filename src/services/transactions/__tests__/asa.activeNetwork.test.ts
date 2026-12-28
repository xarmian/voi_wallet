/**
 * ASA opt-in and opt-out sign and submit only on the active network: asked for
 * another network they refuse before anything is signed, and a switch between
 * signing and submitting means nothing is submitted.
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
import {
  NetworkChangedError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';
import { submitAsaOptIn, submitAsaOptOut } from '../asa';

const mockGetInstance = NetworkService.getInstance as unknown as jest.Mock;
const mockSign = SecureKeyManager.signTransaction as unknown as jest.Mock;

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const ADDRESS = algosdk.generateAccount().addr.toString();
const CREATOR = algosdk.generateAccount().addr.toString();
const ASSET_ID = 31566704;

let active: NetworkId;
let submit: jest.Mock;

function serviceWith(assets: { assetId: number; amount: number }[]) {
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
    submitTransaction: submit,
  };
}

const optIn = () => submitAsaOptIn(ASSET_ID, ADDRESS, ALGO, '1234');
const optOut = () => submitAsaOptOut(ASSET_ID, ADDRESS, ALGO, '1234');
const cases = [
  ['opt-in', optIn, [] as { assetId: number; amount: number }[]],
  ['opt-out', optOut, [{ assetId: ASSET_ID, amount: 0 }]],
] as const;

beforeEach(() => {
  jest.clearAllMocks();
  active = VOI;
  setActiveNetworkResolver(() => active);
  submit = jest.fn().mockResolvedValue({ txId: 'TXID', confirmed: true });
  mockSign.mockResolvedValue(new Uint8Array([1]));
});
afterAll(() => setActiveNetworkResolver(() => VOI));

describe.each(cases)('%s', (_name, run, holdings) => {
  beforeEach(() => mockGetInstance.mockReturnValue(serviceWith([...holdings])));

  it('for a network that is not active refuses and signs nothing', async () => {
    await expect(run()).rejects.toBeInstanceOf(NetworkChangedError);
    expect(mockSign).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('submits nothing when the network changes after signing', async () => {
    active = ALGO;
    mockSign.mockImplementation(async () => {
      active = VOI;
      return new Uint8Array([1]);
    });
    await expect(run()).rejects.toBeInstanceOf(NetworkChangedError);
    expect(mockSign).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it('signs and submits on the active network', async () => {
    active = ALGO;
    await expect(run()).resolves.toEqual({ txId: 'TXID', confirmed: true });
    expect(mockSign.mock.calls[0][3]).toBe(ALGO);
    expect(submit).toHaveBeenCalledTimes(1);
    for (const [networkId] of mockGetInstance.mock.calls) {
      expect(networkId).toBe(ALGO);
    }
  });
});
