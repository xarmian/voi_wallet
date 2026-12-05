import { Buffer } from 'buffer';
import { NetworkService } from '..';
import { NetworkId, NetworkIdentityError } from '@/types/network';
import { getNetworkConfig } from '../config';

describe('transaction params genesis guard', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each(['getSuggestedParams', 'getTransactionParams'] as const)(
    '%s rejects a different chain',
    async (method) => {
      const service = NetworkService.getInstance(NetworkId.VOI_MAINNET);
      jest
        .spyOn(service.getAlgodClient(), 'getTransactionParams')
        .mockReturnValue({
          do: async () => ({
            genesisHash: new Uint8Array(32),
            genesisID: 'wrong',
          }),
        } as any);
      await expect(service[method]()).rejects.toBeInstanceOf(
        NetworkIdentityError
      );
    }
  );
  it.each(['getSuggestedParams', 'getTransactionParams'] as const)(
    '%s preserves matching params',
    async (method) => {
      const service = NetworkService.getInstance(NetworkId.VOI_MAINNET);
      const cfg = getNetworkConfig(NetworkId.VOI_MAINNET);
      const params = {
        genesisHash: new Uint8Array(Buffer.from(cfg.genesisHash, 'base64')),
        genesisID: cfg.genesisId,
        fee: 1000n,
      };
      jest
        .spyOn(service.getAlgodClient(), 'getTransactionParams')
        .mockReturnValue({ do: jest.fn().mockResolvedValue(params) } as any);
      await expect(service[method]()).resolves.toEqual(params);
    }
  );
});
