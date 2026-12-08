import algosdk from 'algosdk';
import { ARC4_RETURN_TAG_HEX } from '../abi';

export const MAINNET_GENESIS = 'wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=';

export function suggestedParams(
  overrides: Partial<algosdk.SuggestedParams> = {}
): algosdk.SuggestedParams {
  return {
    fee: 0n,
    minFee: 1000n,
    firstValid: 1000n,
    lastValid: 2000n,
    genesisID: 'mainnet-v1.0',
    genesisHash: algosdk.base64ToBytes(MAINNET_GENESIS),
    flatFee: false,
    ...overrides,
  };
}

/** A logged ARC-4 return value. */
export function returnLog(type: string, value: algosdk.ABIValue): Uint8Array {
  const encoded = algosdk.ABIType.from(type).encode(value);
  const prefix = algosdk.hexToBytes(ARC4_RETURN_TAG_HEX);
  const out = new Uint8Array(prefix.length + encoded.length);
  out.set(prefix);
  out.set(encoded, prefix.length);
  return out;
}

export interface SimGroupResult {
  logs?: (Uint8Array[] | undefined)[];
  failureMessage?: string;
  failedAt?: number[];
}

/** A simulate response with one group, as the code reads it. */
export function simulateResponse(group: SimGroupResult) {
  return {
    txnGroups: [
      {
        failureMessage: group.failureMessage,
        failedAt: group.failedAt,
        txnResults: (group.logs ?? []).map((logs) => ({
          txnResult: { logs },
        })),
      },
    ],
  };
}

/** A request chain: every builder method records itself and returns this. */
export function chain<T>(
  run: (calls: Record<string, unknown[]>) => Promise<T>
): { calls: Record<string, unknown[]> } & Record<string, unknown> {
  const calls: Record<string, unknown[]> = {};
  const builder: Record<string, unknown> = { calls };
  for (const name of ['prefix', 'include', 'limit', 'round', 'next', 'max']) {
    builder[name] = (...args: unknown[]) => {
      calls[name] = args;
      return builder;
    };
  }
  builder.do = () => run(calls);
  return builder as { calls: Record<string, unknown[]> } & Record<
    string,
    unknown
  >;
}
