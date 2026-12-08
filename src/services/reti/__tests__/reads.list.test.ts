import algosdk from 'algosdk';
import { VALIDATOR_INFO_TYPE } from '../abi';
import { decodeValidatorInfo, validatorBoxName } from '../decode';
import { loadValidatorList } from '../reads';
import { clearReadParamsCache } from '../simulateRead';
import type { RetiSource } from '../source';
import {
  MAINNET_GENESIS,
  chain,
  returnLog,
  simulateResponse,
  suggestedParams,
} from './fakeAlgod';
import { fixtureModel } from './fixtureFiles';

const REGISTRY = 2714516089n;
const REGISTRY_ADDRESS = algosdk.getApplicationAddress(REGISTRY).toString();
const fixtureBox = fixtureModel(
  'validatorBox.mainnet.json',
  algosdk.modelsv2.Box
);
const account = fixtureModel(
  'registryAccount.twoPools.mainnet.json',
  algosdk.modelsv2.Account
);

/** Validator 1's box with its id (and config id) replaced. */
function boxFor(id: bigint, configId = id) {
  const info = decodeValidatorInfo(fixtureBox.value);
  const config = [...(info[0] as algosdk.ABIValue[])];
  config[0] = configId;
  const value = VALIDATOR_INFO_TYPE.encode([config, ...info.slice(1)]);
  return { name: validatorBoxName(id), value };
}

const CONSTRAINTS = [
  1n,
  1000000n,
  0n,
  1000000n,
  1000000n,
  2n,
  3n,
  4n,
  8n,
  3n,
  200n,
];
const MBR = [10n, 20n, 30n, 74100n];

interface Page {
  boxes: { name: Uint8Array; value: Uint8Array }[];
  round: bigint;
  nextToken?: string;
}

function makeSource(pages: (calls: Record<string, unknown[]>) => Page) {
  const boxCalls: Record<string, unknown[]>[] = [];
  const getApplicationBoxes = jest.fn((appId: bigint) => {
    expect(appId).toBe(REGISTRY);
    return chain(async (calls) => {
      boxCalls.push(calls);
      return pages(calls);
    });
  });
  const accountInformation = jest.fn(() => ({ do: async () => account }));
  const simulated: algosdk.modelsv2.SimulateRequest[] = [];
  const simulateTransactions = jest.fn(
    (request: algosdk.modelsv2.SimulateRequest) => ({
      do: async () => {
        simulated.push(request);
        return simulateResponse({
          logs: [
            [
              returnLog(
                '(uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64)',
                CONSTRAINTS
              ),
            ],
            [returnLog('(uint64,uint64,uint64,uint64)', MBR)],
          ],
        });
      },
    })
  );
  const source = {
    networkId: 'net',
    registryAppId: REGISTRY,
    registryAddress: REGISTRY_ADDRESS,
    genesisHash: MAINNET_GENESIS,
    algod: {
      getApplicationBoxes,
      accountInformation,
      simulateTransactions,
      getTransactionParams: () => ({ do: async () => suggestedParams() }),
    },
    indexer: {},
  } as unknown as RetiSource;
  return { source, boxCalls, accountInformation, simulated };
}

beforeEach(() => clearReadParamsCache());

describe('loadValidatorList', () => {
  it('reads two pages pinned to the first page round, sorted by id', async () => {
    const { source, boxCalls } = makeSource((calls) =>
      calls.next
        ? { boxes: [boxFor(2n)], round: 100n }
        : {
            boxes: [boxFor(3n), boxFor(1n)],
            round: 100n,
            nextToken: 'b64:next',
          }
    );
    const list = await loadValidatorList(source);
    expect(list.validators.map((v) => v.id)).toEqual([1n, 2n, 3n]);
    expect(list.round).toBe(100n);
    expect(list.skipped).toBe(0);
    expect(boxCalls).toHaveLength(2);
    expect(boxCalls[0].round).toBeUndefined();
    expect(boxCalls[0].include).toEqual(['values']);
    expect(boxCalls[0].prefix).toEqual([new Uint8Array([0x76])]);
    expect(boxCalls[1].round).toEqual([100n]);
    expect(boxCalls[1].next).toEqual(['b64:next']);
    expect(list.constraints.maxAlgoPerValidator).toBe(3n);
    expect(list.constraints.amtConsideredSaturated).toBe(4n);
    expect(list.mbr.addStakerMbr).toBe(74100n);
    expect([...list.pools.keys()].sort()).toEqual(['2714622967', '2715490944']);
    expect(Object.isFrozen(list.validators)).toBe(true);
  });

  it('starts again once when a later page answers for another round', async () => {
    let attempt = 0;
    const { source, boxCalls } = makeSource((calls) => {
      if (!calls.next) {
        attempt += 1;
        return {
          boxes: [boxFor(1n)],
          round: attempt === 1 ? 100n : 105n,
          nextToken: 'b64:next',
        };
      }
      return { boxes: [boxFor(2n)], round: attempt === 1 ? 101n : 105n };
    });
    const list = await loadValidatorList(source);
    expect(boxCalls).toHaveLength(4);
    expect(list.round).toBe(105n);
    expect(list.validators.map((v) => v.id)).toEqual([1n, 2n]);
  });

  it('gives up when the round changes again', async () => {
    let round = 100n;
    const { source } = makeSource((calls) => {
      round += 1n;
      return calls.next
        ? { boxes: [boxFor(2n)], round }
        : { boxes: [boxFor(1n)], round, nextToken: 'b64:next' };
    });
    await expect(loadValidatorList(source)).rejects.toThrow();
  });

  it('skips and counts a box that fails to decode', async () => {
    const short = { name: validatorBoxName(4n), value: new Uint8Array(1000) };
    const wrongId = boxFor(5n, 6n);
    const notAValidator = {
      name: new Uint8Array([0x76, 1, 2]),
      value: new Uint8Array(1),
    };
    const { source } = makeSource(() => ({
      boxes: [boxFor(2n), short, wrongId, notAValidator, boxFor(1n)],
      round: 100n,
    }));
    const list = await loadValidatorList(source);
    expect(list.validators.map((v) => v.id)).toEqual([1n, 2n]);
    expect(list.skipped).toBe(2);
  });

  it('carries no user address: the account read and the simulate are the registry', async () => {
    const { source, accountInformation, simulated } = makeSource(() => ({
      boxes: [boxFor(1n)],
      round: 100n,
    }));
    await loadValidatorList(source);
    expect(accountInformation.mock.calls).toEqual([[REGISTRY_ADDRESS]]);
    expect(simulated).toHaveLength(1);
    for (const signed of simulated[0].txnGroups[0].txns) {
      expect(signed.txn.sender.toString()).toBe(REGISTRY_ADDRESS);
      expect(signed.txn.applicationCall!.accounts).toEqual([]);
      expect(signed.txn.applicationCall!.appArgs.length).toBe(1);
    }
  });
});
