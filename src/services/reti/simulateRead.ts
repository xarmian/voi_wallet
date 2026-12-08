/**
 * Read-only contract calls through simulate. Nothing here is signed or sent.
 *
 * Every call is an app call from the registry's own application account at
 * the minimum fee, so no user address reaches the node. Calls go out in
 * groups of up to 16, one group per request (a node simulates one group at a
 * time). The extra opcode budget means the contracts never run their
 * budget-raising inner calls. A call's result is read from its ARC-4 return
 * log; a call that fails is reported on its own, and the calls after it in
 * the group are simulated again without it.
 */
import algosdk from 'algosdk';
import { NetworkIdentityError } from '@/types/network';
import { ARC4_RETURN_TAG_HEX, bytesToHex } from './abi';
import { timed } from './errors';
import { NO_METER, type ReadMeter } from './meter';
import type { RetiSource } from './source';

export interface ReadCall {
  appId: bigint;
  method: algosdk.ABIMethod;
  args?: algosdk.ABIValue[];
}

export type ReadResult =
  { ok: true; value: algosdk.ABIValue } | { ok: false; error: string };

export const MAX_GROUP_SIZE = 16;
export const EXTRA_OPCODE_BUDGET = 320_000;
/** How long fetched transaction parameters are reused for reads. */
export const READ_PARAMS_TTL_MS = 120_000;
const VALIDITY_ROUNDS = 1000n;

const paramsCache = new Map<
  string,
  { params: algosdk.SuggestedParams; at: number }
>();

/** Forget cached transaction parameters (tests, and a staking reset). */
export function clearReadParamsCache(): void {
  paramsCache.clear();
}

async function readParams(
  source: RetiSource,
  meter: ReadMeter
): Promise<algosdk.SuggestedParams> {
  const cached = paramsCache.get(source.networkId);
  if (cached && Date.now() - cached.at < READ_PARAMS_TTL_MS)
    return cached.params;
  meter.count('algod.params');
  const params = await timed(source.algod.getTransactionParams().do());
  const genesis = algosdk.bytesToBase64(params.genesisHash ?? new Uint8Array());
  if (genesis !== source.genesisHash)
    throw new NetworkIdentityError(source.networkId);
  paramsCache.set(source.networkId, { params, at: Date.now() });
  return params;
}

function buildGroup(
  source: RetiSource,
  params: algosdk.SuggestedParams,
  calls: readonly ReadCall[],
  offset: number
): algosdk.Transaction[] {
  const suggestedParams: algosdk.SuggestedParams = {
    ...params,
    fee: params.minFee,
    flatFee: true,
    lastValid: BigInt(params.firstValid) + VALIDITY_ROUNDS,
  };
  const encoder = new TextEncoder();
  const txns = calls.map((call, i) =>
    algosdk.makeApplicationCallTxnFromObject({
      sender: source.registryAddress,
      appIndex: call.appId,
      onComplete: algosdk.OnApplicationComplete.NoOpOC,
      appArgs: [
        call.method.getSelector(),
        ...call.method.args.map((arg, k) =>
          (arg.type as algosdk.ABIType).encode((call.args ?? [])[k])
        ),
      ],
      suggestedParams,
      // Identical reads in one group must still be distinct transactions.
      note: encoder.encode(`r${offset + i}`),
    })
  );
  if (txns.length > 1) algosdk.assignGroupID(txns);
  return txns;
}

function returnValue(
  call: ReadCall,
  logs: Uint8Array[] | undefined
): ReadResult {
  const last = logs?.[logs.length - 1];
  if (
    !last ||
    last.length < 4 ||
    bytesToHex(last.slice(0, 4)) !== ARC4_RETURN_TAG_HEX
  )
    return { ok: false, error: 'No return value' };
  const returns = call.method.returns.type;
  if (returns === 'void') return { ok: true, value: true };
  try {
    return {
      ok: true,
      value: (returns as algosdk.ABIType).decode(last.slice(4)),
    };
  } catch {
    return { ok: false, error: 'Unreadable return value' };
  }
}

async function simulateGroup(
  source: RetiSource,
  params: algosdk.SuggestedParams,
  calls: readonly ReadCall[],
  offset: number,
  meter: ReadMeter
): Promise<ReadResult[]> {
  const txns = buildGroup(source, params, calls, offset);
  const request = new algosdk.modelsv2.SimulateRequest({
    txnGroups: [
      new algosdk.modelsv2.SimulateRequestTransactionGroup({
        txns: txns.map((txn) => new algosdk.SignedTransaction({ txn })),
      }),
    ],
    allowEmptySignatures: true,
    allowUnnamedResources: true,
    extraOpcodeBudget: EXTRA_OPCODE_BUDGET,
  });
  meter.count('algod.simulate');
  const response = await timed(source.algod.simulateTransactions(request).do());
  const group = response.txnGroups[0];
  const results = group?.txnResults ?? [];
  if (!group?.failureMessage)
    return calls.map((call, i) =>
      returnValue(call, results[i]?.txnResult.logs)
    );

  const failedAt = group.failedAt?.[0];
  const message = group.failureMessage;
  if (failedAt === undefined || failedAt < 0 || failedAt >= calls.length)
    return calls.map(() => ({ ok: false, error: message }));
  const before = calls
    .slice(0, failedAt)
    .map((call, i) => returnValue(call, results[i]?.txnResult.logs));
  const rest = calls.slice(failedAt + 1);
  const after = rest.length
    ? await simulateGroup(source, params, rest, offset + failedAt + 1, meter)
    : [];
  return [...before, { ok: false, error: message }, ...after];
}

/** Simulate `calls` as read-only calls; one result per call, in order. */
export async function simulateReadOnly(
  source: RetiSource,
  calls: readonly ReadCall[],
  meter: ReadMeter = NO_METER
): Promise<ReadResult[]> {
  if (calls.length === 0) return [];
  const params = await readParams(source, meter);
  const chunks: ReadCall[][] = [];
  for (let i = 0; i < calls.length; i += MAX_GROUP_SIZE)
    chunks.push(calls.slice(i, i + MAX_GROUP_SIZE));
  const results = await Promise.all(
    chunks.map((chunk, i) =>
      simulateGroup(source, params, chunk, i * MAX_GROUP_SIZE, meter)
    )
  );
  return results.flat();
}
