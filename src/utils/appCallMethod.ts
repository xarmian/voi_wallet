import algosdk from 'algosdk';
import { canonicalAddress } from '@/utils/canonicalAddress';

export interface AppCallMethod {
  name: string;
  returnType: string;
  args: { type: string; value: string }[];
  appArgs: Uint8Array[];
}

// An app call carries 16 arguments at most, and the selector is the first.
const MAX_METHOD_ARGS = 15;

/**
 * Reads an ABI method call: what to show, and the app arguments to sign for
 * it. Null when any part of it can't be read exactly. Never throws.
 */
export function readAppCallMethod(
  signature: string,
  args: string[]
): AppCallMethod | null {
  try {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*\(/.test(signature)) return null;
    const method = algosdk.ABIMethod.fromSignature(signature);
    if (method.getSignature() !== signature) return null;
    if (args.length !== method.args.length || args.length > MAX_METHOD_ARGS) {
      return null;
    }

    const shown: AppCallMethod['args'] = [];
    const appArgs = [method.getSelector()];
    for (const [index, { type }] of method.args.entries()) {
      const read = readArgument(type, args[index]);
      if (!read) return null;
      shown.push({ type: type.toString(), value: read.value });
      appArgs.push(read.encoded);
    }
    return {
      name: method.name,
      returnType: method.returns.type.toString(),
      args: shown,
      appArgs,
    };
  } catch {
    return null;
  }
}

function readArgument(
  type: algosdk.ABIArgumentType,
  value: string
): { value: string; encoded: Uint8Array } | null {
  if (type instanceof algosdk.ABIUintType) {
    if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
    return { value, encoded: type.encode(BigInt(value)) };
  }
  if (type instanceof algosdk.ABIBoolType) {
    if (value !== 'true' && value !== 'false') return null;
    return { value, encoded: type.encode(value === 'true') };
  }
  if (type instanceof algosdk.ABIAddressType) {
    const address = canonicalAddress(value);
    if (!address) return null;
    return { value: address, encoded: type.encode(address) };
  }
  return null;
}
