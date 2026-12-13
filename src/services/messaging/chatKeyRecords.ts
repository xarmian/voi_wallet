import type { ChatKeyScheme } from './chatKeys';

/** Where a record sits on chain. */
export interface ChatKeyPosition {
  round: number;
  /** Position in the block. */
  intra: number;
}

/** A published chat key. `pk` is the base64 X25519 public key. */
export interface V1Record extends ChatKeyPosition {
  pk: string;
  txId: string;
}

/** A valid v3 record: what a v1 record says, and the key it came from. */
export interface V3Record extends V1Record {
  m: ChatKeyScheme;
  /** The address whose key signed the record and derived `pk`. */
  auth: string;
  /** The chat secret before this one, sealed under this one. */
  prev?: { n: string; c: string };
}

/** An account's chat key records, newest first. */
export interface ChatKeyRecords {
  v1: V1Record[];
  v3: V3Record[];
}
