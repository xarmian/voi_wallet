/** The displayed rate of a quote, for tokens of any number of decimals. */
import { NetworkId } from '@/types/network';
import { DeflexSwapService } from '..';

const mockQuote = {
  quote: 500n,
  userPriceImpact: 0.1,
  usdIn: 1,
  usdOut: 1,
  route: [],
};
jest.mock('@txnlab/deflex', () => ({
  DeflexClient: class {
    newQuote = async () => mockQuote;
    newSwap = async () => ({
      addSwapTransactions: async () => {},
      buildGroup: async () => [{}],
      deflexTxns: [{ logicSigBlob: new Uint8Array([1, 2, 3]) }],
    });
  },
}));

process.env.EXPO_PUBLIC_DEFLEX_API_KEY = 'test';
const service = DeflexSwapService.getInstance(NetworkId.ALGORAND_MAINNET);
const quote = (decimals: Record<number, number | undefined>) => {
  jest
    .spyOn(service, 'getTokenById')
    .mockImplementation(async (id) =>
      decimals[id] === undefined
        ? undefined
        : ({ id, decimals: decimals[id] } as never)
    );
  return service.getQuote({
    inputTokenId: 1,
    outputTokenId: 2,
    amount: '2000000',
    slippageTolerance: 1,
    userAddress: 'A'.repeat(58),
  } as never);
};
afterEach(() => jest.restoreAllMocks());

it.each([
  ['to a token with 0 decimals', { 1: 6, 2: 0 }, 250],
  ['from a token with 0 decimals', { 1: 0, 2: 6 }, 500e-6 / 2_000_000],
  ['between tokens with 6 decimals', { 1: 6, 2: 6 }, 0.00025],
  ['with a token that is not listed', { 1: 6 }, 0.00025],
])('%s', async (_name, decimals, rate) => {
  const result = await quote(decimals);
  expect(result.rate).toBeCloseTo(rate, 12);
  // Only the rate depends on decimals.
  expect(result).toMatchObject({
    inputAmount: '2000000',
    outputAmount: '500',
    minimumOutputAmount: '495',
    unsignedTransactions: ['AQID'],
  });
});
