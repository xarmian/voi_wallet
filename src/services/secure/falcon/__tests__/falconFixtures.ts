/**
 * Shared fixture access for the Falcon suites. Every key, mnemonic and address
 * in fixtures/ is a public test value from the go-algorand cross-checked spike:
 * never fund any of them.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import algosdk from 'algosdk';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

const FIXTURES = resolve(__dirname, 'fixtures');

export interface KatVector {
  id: number;
  label: string;
  ed25519Seed: string;
  ed25519Address: string;
  pqSeed: string;
  falconPublicKey: string;
  falconPublicKeySha256: string;
  falconAddress: string;
  salt: number;
  txn: {
    sender: string;
    receiver: string;
    amount: number;
    fee: number;
    firstValid: number;
    lastValid: number;
    genesisID: string;
    genesisHash: string;
    txid: string;
    bytesToSign: string;
    pqsig: { sch: string; slt: number; sigSha256: string; sigHex?: string };
  };
  rekey?: {
    sender: string;
    sgnr: string;
    txid: string;
    sigSha256: string;
  };
}

export interface KatFile {
  scheme: string;
  vectors: KatVector[];
  published: { source: string; expected?: string; salt?: number }[];
  chain: { file: string; txid: string; sender: string; onChainSalt: number }[];
}

export interface IndexerTxn {
  id: string;
  sender: string;
  fee: number;
  'first-valid': number;
  'last-valid': number;
  'genesis-id': string;
  'genesis-hash': string;
  note?: string;
  'tx-type': string;
  'payment-transaction': { amount: number; receiver: string };
  signature: {
    pqsig: {
      'public-key': string;
      signature: string;
      scheme: string;
      salt?: number;
    };
  };
}

export function readFixture<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURES, name), 'utf8')) as T;
}

export const kat = readFixture<KatFile>('kat-vectors.json');

export const fromHex = (h: string): Uint8Array => hexToBytes(h);
export const fromB64 = (s: string): Uint8Array =>
  new Uint8Array(Buffer.from(s, 'base64'));
export const sha256Hex = (b: Uint8Array): string => bytesToHex(sha256(b));
export const hex = (b: Uint8Array): string => bytesToHex(b);

/** go-algorand cmd/algokey/salted_test.go:110-127: entropy 0x01..0x20. */
export const GO_ALGORAND_ENTROPY = Uint8Array.from(
  { length: 32 },
  (_, i) => i + 1
);
export const GO_ALGORAND_ADDRESS =
  'ZEJ4BLG3XWAUUZQGCEDJLYIC6D2NCWHRSX5DJMDPE54PXXR7G3PCQTARXU';

export function entropyOf(v: KatVector): Uint8Array {
  return fromHex(v.ed25519Seed);
}

export function paymentTxn(p: {
  sender: string;
  receiver: string;
  amount: number;
  fee: number;
  firstValid: number;
  lastValid: number;
  genesisID: string;
  genesisHashB64: string;
  note?: Uint8Array;
}): algosdk.Transaction {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: p.sender,
    receiver: p.receiver,
    amount: p.amount,
    note: p.note,
    suggestedParams: {
      flatFee: true,
      fee: p.fee,
      minFee: 1000,
      firstValid: p.firstValid,
      lastValid: p.lastValid,
      genesisID: p.genesisID,
      genesisHash: fromB64(p.genesisHashB64),
    },
  });
}

/** The vector's fixture payment: its Falcon address pays its ed25519 address. */
export function vectorTxn(v: KatVector): algosdk.Transaction {
  return paymentTxn({
    sender: v.txn.sender,
    receiver: v.txn.receiver,
    amount: v.txn.amount,
    fee: v.txn.fee,
    firstValid: v.txn.firstValid,
    lastValid: v.txn.lastValid,
    genesisID: v.txn.genesisID,
    genesisHashB64: v.txn.genesisHash,
  });
}

/** Vector 1's rekeyed payment: the ed25519 account sends, Falcon authorises. */
export function rekeyTxn(v: KatVector): algosdk.Transaction {
  return paymentTxn({
    sender: v.ed25519Address,
    receiver: v.ed25519Address,
    amount: 1000,
    fee: 3000,
    firstValid: 1000,
    lastValid: 2000,
    genesisID: v.txn.genesisID,
    genesisHashB64: v.txn.genesisHash,
  });
}

/** Rebuilds an on-chain payment from its indexer JSON. */
export function indexerTxn(t: IndexerTxn): algosdk.Transaction {
  const pay = t['payment-transaction'];
  return paymentTxn({
    sender: t.sender,
    receiver: pay.receiver,
    amount: pay.amount,
    fee: t.fee,
    firstValid: t['first-valid'],
    lastValid: t['last-valid'],
    genesisID: t['genesis-id'],
    genesisHashB64: t['genesis-hash'],
    note: t.note ? fromB64(t.note) : undefined,
  });
}

export const CHAIN_FILES = [
  'idx-4160-pqsig.json',
  'idx-voi-pqsig-range.json',
] as const;

export function chainTxn(file: string): IndexerTxn {
  return readFixture<{ transactions: IndexerTxn[] }>(file).transactions[0];
}
