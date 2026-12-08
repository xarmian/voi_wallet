import algosdk from 'algosdk';
import { METHODS } from '../abi';
import {
  clearReadParamsCache,
  simulateReadOnly,
  type ReadCall,
} from '../simulateRead';
import type { RetiSource } from '../source';
import {
  MAINNET_GENESIS,
  returnLog,
  simulateResponse,
  suggestedParams,
} from './fakeAlgod';

const REGISTRY = 2714516089n;
const REGISTRY_ADDRESS = algosdk.getApplicationAddress(REGISTRY).toString();
const MBR_TYPE = '(uint64,uint64,uint64,uint64)';

type Request = algosdk.modelsv2.SimulateRequest;

function makeSource(
  respond: (request: Request, index: number) => unknown,
  params = suggestedParams()
) {
  const requests: Request[] = [];
  const getTransactionParams = jest.fn(() => ({ do: async () => params }));
  const simulateTransactions = jest.fn((request: Request) => ({
    do: async () => {
      requests.push(request);
      return respond(request, requests.length - 1);
    },
  }));
  const source = {
    networkId: 'net',
    registryAppId: REGISTRY,
    registryAddress: REGISTRY_ADDRESS,
    genesisHash: MAINNET_GENESIS,
    algod: { getTransactionParams, simulateTransactions },
    indexer: {},
  } as unknown as RetiSource;
  return { source, requests, getTransactionParams, simulateTransactions };
}

/** Every call answers with its own position in the request. */
const echo = (request: Request) =>
  simulateResponse({
    logs: request.txnGroups[0].txns.map((_, i) => [
      returnLog(MBR_TYPE, [BigInt(i), 0n, 0n, 0n]),
    ]),
  });

const call = (appId = REGISTRY): ReadCall => ({
  appId,
  method: METHODS.getMbrAmounts,
});

beforeEach(() => clearReadParamsCache());

describe('simulateReadOnly', () => {
  it('sends 20 calls as one group of 16 and one of 4, one group per request', async () => {
    const { source, requests } = makeSource(echo);
    const results = await simulateReadOnly(
      source,
      Array.from({ length: 20 }, () => call())
    );
    expect(requests.map((r) => r.txnGroups.length)).toEqual([1, 1]);
    expect(requests.map((r) => r.txnGroups[0].txns.length)).toEqual([16, 4]);
    expect(results).toHaveLength(20);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.map((r) => (r.ok ? (r.value as bigint[])[0] : -1n))).toEqual(
      [...Array.from({ length: 16 }, (_, i) => BigInt(i)), 0n, 1n, 2n, 3n]
    );
  });

  it('simulates as the registry at the minimum fee with the extra budget', async () => {
    const { source, requests } = makeSource(echo);
    await simulateReadOnly(source, [call(), call(55n)]);
    const request = requests[0];
    expect(request.allowEmptySignatures).toBe(true);
    expect(request.allowUnnamedResources).toBe(true);
    expect(request.extraOpcodeBudget).toBe(320000);
    const txns = request.txnGroups[0].txns.map((s) => s.txn);
    for (const txn of txns) {
      expect(txn.sender.toString()).toBe(REGISTRY_ADDRESS);
      expect(txn.fee).toBe(1000n);
      expect(txn.type).toBe('appl');
    }
    expect(txns.map((t) => t.applicationCall!.appIndex)).toEqual([
      REGISTRY,
      55n,
    ]);
    // Identical calls stay distinct transactions.
    expect(new Set(txns.map((t) => t.txID())).size).toBe(2);
    // Grouped together.
    expect(txns[0].group).toEqual(txns[1].group);
  });

  it('reports a failed call and runs the calls after it again', async () => {
    const { source, requests } = makeSource((request, index) =>
      index === 0
        ? simulateResponse({
            logs: [
              [returnLog(MBR_TYPE, [7n, 0n, 0n, 0n])],
              undefined,
              undefined,
            ],
            failureMessage: 'logic eval error: account not found',
            failedAt: [1],
          })
        : echo(request)
    );
    const results = await simulateReadOnly(source, [call(), call(), call()]);
    expect(results[0]).toEqual({ ok: true, value: [7n, 0n, 0n, 0n] });
    expect(results[1].ok).toBe(false);
    expect(!results[1].ok && results[1].error).toContain('account not found');
    expect(results[2]).toEqual({ ok: true, value: [0n, 0n, 0n, 0n] });
    expect(requests.map((r) => r.txnGroups[0].txns.length)).toEqual([3, 1]);
  });

  it('fails every call of a group with no failure position', async () => {
    const { source } = makeSource(() =>
      simulateResponse({ logs: [], failureMessage: 'boom' })
    );
    const results = await simulateReadOnly(source, [call(), call()]);
    expect(results.map((r) => r.ok)).toEqual([false, false]);
  });

  it('reports a call with no return value as an error', async () => {
    const { source } = makeSource(() => simulateResponse({ logs: [[]] }));
    const [result] = await simulateReadOnly(source, [call()]);
    expect(result.ok).toBe(false);
  });

  it('reuses the transaction parameters for a short while', async () => {
    const { source, getTransactionParams } = makeSource(echo);
    await simulateReadOnly(source, [call()]);
    await simulateReadOnly(source, [call()]);
    expect(getTransactionParams).toHaveBeenCalledTimes(1);
  });

  it("refuses a node that answers for another network's genesis", async () => {
    const other = suggestedParams({ genesisHash: new Uint8Array(32) });
    const { source, simulateTransactions } = makeSource(echo, other);
    await expect(simulateReadOnly(source, [call()])).rejects.toThrow();
    expect(simulateTransactions).not.toHaveBeenCalled();
  });

  it('makes no request for no calls', async () => {
    const { source, getTransactionParams } = makeSource(echo);
    expect(await simulateReadOnly(source, [])).toEqual([]);
    expect(getTransactionParams).not.toHaveBeenCalled();
  });
});
