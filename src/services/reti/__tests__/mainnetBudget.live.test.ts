/**
 * @jest-environment node
 */
/**
 * Node-call budget and timing against Algorand mainnet. Skipped unless
 * RETI_LIVE=1, since it reads public mainnet nodes:
 *
 *   RETI_LIVE=1 npx jest src/services/reti/__tests__/mainnetBudget.live.test.ts
 *
 * The list must take at most 4 calls (plus one per extra box page) and a
 * staker's stakes at most 2 algod calls and 1 + P indexer calls, P being the
 * distinct pools the staker ever entered.
 */
import * as https from 'https';
import algosdk from 'algosdk';
import { getNetworkConfig } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import { loadStakerOverview, loadValidatorList } from '../reads';
import { clearReadParamsCache } from '../simulateRead';
import { retiSourceFromClients } from '../source';

const LIVE = process.env.RETI_LIVE === '1';

/**
 * algosdk's HTTP client over Node's https module: the test environment's
 * global fetch is a stub.
 */
function nodeHttpClient(baseUrl: string): algosdk.BaseHTTPClient {
  const request = (
    method: string,
    relativePath: string,
    data: Uint8Array | undefined,
    query: Record<string, unknown> | undefined,
    headers: Record<string, string> | undefined
  ) =>
    new Promise<algosdk.BaseHTTPClientResponse>((resolve, reject) => {
      const url = new URL(baseUrl.replace(/\/$/, '') + relativePath);
      for (const [key, value] of Object.entries(query ?? {}))
        if (value !== undefined) url.searchParams.set(key, String(value));
      const req = https.request(
        url,
        { method, headers: { ...headers } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const response = {
              body: new Uint8Array(Buffer.concat(chunks)),
              status: res.statusCode ?? 0,
              headers: Object.fromEntries(
                Object.entries(res.headers).map(([k, v]) => [k, String(v)])
              ),
            };
            if (response.status >= 200 && response.status < 300)
              resolve(response);
            else
              reject(
                Object.assign(new Error(`HTTP ${response.status}`), {
                  response,
                })
              );
          });
        }
      );
      req.on('error', reject);
      if (data) req.write(Buffer.from(data));
      req.end();
    });
  return {
    get: (path, query, headers) =>
      request('GET', path, undefined, query, headers),
    post: (path, data, query, headers) =>
      request('POST', path, data, query, headers),
    delete: (path, data, query, headers) =>
      request('DELETE', path, data, query, headers),
  };
}
const STAKER = 'A2CJCTP2LR75CUEOIAJXOMNJWP6KIYAI3KZRIGLJEWVRZLDLOG6KCWBRNE';

function counted<T extends algosdk.Algodv2 | algosdk.Indexer>(client: T) {
  const paths: string[] = [];
  for (const method of ['get', 'post'] as const) {
    const original = client.c[method].bind(client.c);
    jest
      .spyOn(client.c, method)
      .mockImplementation((args: Parameters<typeof original>[0]) => {
        paths.push(`${method.toUpperCase()} ${args.relativePath}`);
        return original(args as never);
      });
  }
  return paths;
}

(LIVE ? describe : describe.skip)('mainnet read budget', () => {
  jest.setTimeout(120_000);

  it('stays within the list and stakes budgets', async () => {
    clearReadParamsCache();
    const config = getNetworkConfig(NetworkId.ALGORAND_MAINNET);
    const algod = new algosdk.Algodv2(nodeHttpClient(config.algod.url), '');
    const indexer = new algosdk.Indexer(nodeHttpClient(config.indexer.url), '');
    const algodCalls = counted(algod);
    const indexerCalls = counted(indexer);
    const source = retiSourceFromClients(config, algod, indexer)!;

    const t0 = Date.now();
    const list = await loadValidatorList(source);
    const listMs = Date.now() - t0;
    const listAlgod = [...algodCalls];
    algodCalls.length = 0;

    const t1 = Date.now();
    const stakes = await loadStakerOverview(source, STAKER, {
      pools: list.pools,
    });
    const stakesMs = Date.now() - t1;
    const pools = new Set<string>();
    for (const id of stakes.ledger?.poolValidators.keys() ?? []) pools.add(id);

    const rows = [
      ['flow', 'algod', 'indexer', 'ms'],
      ['list', String(listAlgod.length), '0', String(listMs)],
      [
        'my stakes',
        String(algodCalls.length),
        String(indexerCalls.length),
        String(stakesMs),
      ],
    ];
    console.log(
      [
        `validators ${list.validators.length} (skipped ${list.skipped}), pools ${list.pools.size}, round ${list.round}`,
        `staker keys ${stakes.keys.length}, pools in history ${pools.size}, ledger ${stakes.ledger ? 'ok' : 'unavailable'}`,
        ...rows.map((r) => r.join(' | ')),
        `list calls: ${listAlgod.join(', ')}`,
        `stakes calls: ${[...algodCalls, ...indexerCalls].join(', ')}`,
      ].join('\n')
    );

    const boxPages = listAlgod.filter((p) => p.includes('/boxes')).length;
    expect(listAlgod.length).toBeLessThanOrEqual(4 + (boxPages - 1));
    expect(list.validators.length).toBeGreaterThan(200);
    expect(algodCalls.length).toBeLessThanOrEqual(2);
    expect(indexerCalls.length).toBeLessThanOrEqual(1 + pools.size);
    expect(stakes.keys.length).toBeGreaterThan(0);
  });
});
