import { DEFAULT_NETWORK_ID } from '@/services/network/config';
import { MimirApiService } from '../index';

const service = MimirApiService.forNetwork(DEFAULT_NETWORK_ID)!;

describe('MimirApiService.getAllAccountAssets', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lists every asset when a balance changes while the list is loading', async () => {
    const holdings = Array.from({ length: 101 }, (_, i) => ({
      contractId: i + 1,
      balance: 1000 - i,
    }));

    // Answers like the server: ranked by balance, 100 rows unless asked for more.
    jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const params = new URL(String(input)).searchParams;
      const limit = Math.min(Number(params.get('limit') ?? 100), 1000);
      const offset = Number(params.get('next-token') ?? 0);
      const end = offset + limit;
      const balances = [...holdings]
        .sort((a, b) => b.balance - a.balance)
        .slice(offset, end)
        .map((holding) => ({
          ...holding,
          balance: String(holding.balance),
          name: 'Token',
          symbol: 'TKN',
          assetType: 'arc200',
        }));
      // The lowest holding receives funds after the first answer.
      holdings[100].balance = 5000;
      return new Response(
        JSON.stringify({
          balances,
          'next-token': holdings.length > end ? String(end) : null,
        })
      );
    });

    const assets = await service.getAllAccountAssets('ADDRESS');

    expect(new Set(assets.map((asset) => asset.contractId)).size).toBe(101);
  });
});
