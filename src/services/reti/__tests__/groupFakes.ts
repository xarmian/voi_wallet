/**
 * A fake node for the group builders: simulate answers scripted per call,
 * one app read per pool, and the suggested params. Requests are recorded.
 */
import algosdk from 'algosdk';
import { returnLog, suggestedParams, MAINNET_GENESIS } from './fakeAlgod';
import { SIGNATURES } from '../abi';
import type { RetiSource } from '../source';
import type { Validator } from '../decode';
import { validatorWith, ALGO } from './ruleFixtures';

export const REGISTRY = 2714516089n;
export const REGISTRY_ADDRESS = algosdk
  .getApplicationAddress(REGISTRY)
  .toString();
export const STAKER = algosdk.encodeAddress(new Uint8Array(32).fill(42));
export const NETWORK = 'algorand-mainnet';
export const REWARD_TOKEN = 555n;

/** A validator (id 7) with two pools, apps 1000 and 1001. */
export function testValidator(rewardTokenId = 0n): Validator {
  return validatorWith([[10_000n * ALGO], [20_000n * ALGO]], {
    rewardTokenId,
  });
}

export interface SimAnswer {
  failureMessage?: string;
  failedAt?: number[];
  groupUsage?: number;
  /** Group-level unnamed resources. */
  unnamed?: Record<string, unknown>;
  /** Per-transaction unnamed resources, by index. */
  txnUnnamed?: Record<number, Record<string, unknown>>;
  /** The main call's return, logged on the last transaction. */
  returnValue?: { type: string; value: algosdk.ABIValue };
}

export interface FakeNode {
  source: RetiSource;
  networkService: {
    getSuggestedParams: () => Promise<algosdk.SuggestedParams>;
  };
  simulateRequests: algosdk.modelsv2.SimulateRequest[];
  appReads: bigint[];
  /** The decoded transactions of each simulate request. */
  simulatedGroups: () => algosdk.Transaction[][];
}

export function poolApp(
  appId: bigint,
  validatorId: bigint,
  poolId: bigint,
  overrides: { creator?: string; creatorApp?: bigint } = {}
) {
  const entry = (key: string, uint: bigint) => ({
    key: new TextEncoder().encode(key),
    value: { type: 2, uint },
  });
  return {
    id: appId,
    params: {
      creator: overrides.creator ?? REGISTRY_ADDRESS,
      globalState: [
        entry('creatorApp', overrides.creatorApp ?? REGISTRY),
        entry('validatorId', validatorId),
        entry('poolId', poolId),
        entry('minEntryStake', 1000n * ALGO),
      ],
    },
  };
}

/**
 * A node whose simulate answers come from `answers` in order (the last one
 * repeats), whose apps are `apps` and whose params are `params`.
 */
export function fakeNode(
  answers: SimAnswer[],
  options: {
    apps?: Record<string, ReturnType<typeof poolApp>>;
    params?: Partial<algosdk.SuggestedParams>;
  } = {}
): FakeNode {
  const simulateRequests: algosdk.modelsv2.SimulateRequest[] = [];
  const appReads: bigint[] = [];
  let n = 0;
  const algod = {
    simulateTransactions: (request: algosdk.modelsv2.SimulateRequest) => ({
      do: async () => {
        simulateRequests.push(request);
        const answer = answers[Math.min(n++, answers.length - 1)];
        const txns = request.txnGroups[0].txns;
        return {
          txnGroups: [
            {
              failureMessage: answer.failureMessage,
              failedAt: answer.failedAt,
              groupUsage: answer.groupUsage,
              unnamedResourcesAccessed: answer.unnamed,
              txnResults: txns.map((_, i) => ({
                txnResult: {
                  logs:
                    i === txns.length - 1 && answer.returnValue
                      ? [
                          returnLog(
                            answer.returnValue.type,
                            answer.returnValue.value
                          ),
                        ]
                      : [],
                },
                unnamedResourcesAccessed: answer.txnUnnamed?.[i],
              })),
            },
          ],
        };
      },
    }),
    getApplicationByID: (id: bigint | number) => ({
      do: async () => {
        appReads.push(BigInt(id));
        const app = options.apps?.[BigInt(id).toString()];
        if (!app) throw Object.assign(new Error('not found'), { status: 404 });
        return app;
      },
    }),
  };
  const source: RetiSource = {
    networkId: NETWORK,
    registryAppId: REGISTRY,
    registryAddress: REGISTRY_ADDRESS,
    genesisHash: MAINNET_GENESIS,
    algod: algod as unknown as algosdk.Algodv2,
    indexer: {} as algosdk.Indexer,
  };
  return {
    source,
    networkService: {
      getSuggestedParams: async () => suggestedParams(options.params),
    },
    simulateRequests,
    appReads,
    simulatedGroups: () =>
      simulateRequests.map((r) => r.txnGroups[0].txns.map((s) => s.txn)),
  };
}

/** The addStake return: (validatorId, poolId, poolAppId). */
export const addStakeReturn = (
  validatorId: bigint,
  poolId: bigint,
  poolAppId: bigint
) => ({
  type: '(uint64,uint64,uint64)',
  value: [validatorId, poolId, poolAppId],
});

export const SELECTOR = {
  gas: algosdk.bytesToHex(
    algosdk.ABIMethod.fromSignature(SIGNATURES.gas).getSelector()
  ),
  addStake: algosdk.bytesToHex(
    algosdk.ABIMethod.fromSignature(SIGNATURES.addStake).getSelector()
  ),
  removeStake: algosdk.bytesToHex(
    algosdk.ABIMethod.fromSignature(SIGNATURES.removeStake).getSelector()
  ),
};

export const decodeAll = (b64s: readonly string[]) =>
  b64s.map((b) => algosdk.decodeUnsignedTransaction(algosdk.base64ToBytes(b)));

export const selectorOf = (txn: algosdk.Transaction) =>
  algosdk.bytesToHex(txn.applicationCall!.appArgs[0]);
