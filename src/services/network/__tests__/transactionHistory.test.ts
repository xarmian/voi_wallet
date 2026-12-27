import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';
import { NetworkService } from '../index';

const address = algosdk.encodeAddress(new Uint8Array(32));

function mockHistory() {
  const service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
  const query = {
    txType: jest.fn().mockReturnThis(),
    assetID: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    nextToken: jest.fn().mockReturnThis(),
    do: jest.fn(),
  };
  const lookupAccountTransactions = jest.fn(() => query);
  const getArc200Transfers = jest.fn();
  Object.assign(service, {
    indexerClient: { lookupAccountTransactions },
    mimirService: { getArc200Transfers },
  });
  return { service, query, lookupAccountTransactions, getArc200Transfers };
}

it('pages through both account history sources until both are finished', async () => {
  const { service, query, lookupAccountTransactions, getArc200Transfers } =
    mockHistory();
  query.do
    .mockResolvedValueOnce({ transactions: [], nextToken: 'next' })
    .mockResolvedValueOnce({ transactions: [] });
  const transfer = (transactionId: string) => ({
    transactionId,
    sender: address,
    receiver: 'recipient',
    amount: '1',
    timestamp: 1,
    contractId: 42,
  });
  getArc200Transfers
    .mockResolvedValueOnce({
      transfers: [transfer('a'), transfer('b')],
      hasMore: true,
    })
    .mockResolvedValueOnce({
      transfers: [transfer('c'), transfer('d')],
      hasMore: true,
    })
    .mockResolvedValueOnce({ transfers: [transfer('e')], hasMore: false });

  const first = await service.getAllTransactionHistory(address, 2);
  const second = await service.getAllTransactionHistory(
    address,
    2,
    first.nextToken
  );
  expect(query.nextToken).toHaveBeenCalledWith('next');
  expect(getArc200Transfers).toHaveBeenNthCalledWith(
    2,
    address,
    undefined,
    2,
    2
  );
  expect(second.nextToken).toBeDefined();
  const third = await service.getAllTransactionHistory(
    address,
    2,
    second.nextToken
  );
  expect(lookupAccountTransactions).toHaveBeenCalledTimes(2);
  expect(getArc200Transfers).toHaveBeenNthCalledWith(
    1,
    address,
    undefined,
    0,
    2
  );
  expect(getArc200Transfers).toHaveBeenNthCalledWith(
    3,
    address,
    undefined,
    4,
    2
  );
  expect(third.transactions.map((tx) => tx.id)).toEqual(['e']);
  expect(third.nextToken).toBeUndefined();
});

it.each([0, 42])(
  'lists only nested payouts to the account for asset %i',
  async (assetId) => {
    const { service, query } = mockHistory();
    const transfer = (receiver: string) => {
      const payout = { amount: 123n, receiver };
      return assetId === 0
        ? { txType: 'pay', sender: 'app', paymentTransaction: payout }
        : {
            txType: 'axfer',
            sender: 'app',
            assetTransferTransaction: { ...payout, assetId },
          };
    };
    query.do.mockResolvedValue({
      transactions: [
        {
          id: 'outer',
          txType: 'appl',
          sender: 'caller',
          innerTxns: [
            {
              txType: 'appl',
              innerTxns: [transfer('other'), transfer(address)],
            },
          ],
        },
      ],
    });

    const result = await service.getAssetTransactionHistory(address, assetId);
    expect(result.transactions).toMatchObject([
      { id: 'outer', innerPath: '0.1', amount: 123n, from: 'app', to: address },
    ]);
  }
);
