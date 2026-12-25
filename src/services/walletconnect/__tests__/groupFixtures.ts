// Groups a dApp could send, for the tests of the network check before a review
// and of the signer's own. All keys are derived test keys; nothing is sent.
import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { getNetworkConfig } from '@/services/network/config';
import { NetworkId } from '@/types/network';

export const VOI = NetworkId.VOI_MAINNET;
export const ALGORAND = NetworkId.ALGORAND_MAINNET;
export const owner = makeAccount('network-check-owner');
const other = makeAccount('network-check-other');

const hashOf = (networkId: NetworkId) =>
  new Uint8Array(
    Buffer.from(getNetworkConfig(networkId).genesisHash, 'base64')
  );
const params = (
  genesisHash: Uint8Array | undefined,
  genesisID: string | undefined
): algosdk.SuggestedParams => ({
  fee: 1000,
  firstValid: 1,
  lastValid: 1001,
  genesisID,
  // An all-zero hash is left out of the encoded bytes.
  genesisHash: genesisHash ?? new Uint8Array(32),
  flatFee: true,
  minFee: 1000,
});
const pay = (
  genesisHash: Uint8Array | undefined,
  genesisID: string | undefined,
  sender = owner.addr
) =>
  algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 1,
    suggestedParams: params(genesisHash, genesisID),
  });
const encode = (txn: algosdk.Transaction) =>
  Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64');

/** An unsigned payment by `owner` on a network. */
export const unsignedOn = (networkId: NetworkId) =>
  encode(pay(hashOf(networkId), getNetworkConfig(networkId).genesisId));
/** The same with no genesis ID, which a transaction may leave out. */
export const unsignedWithoutId = (networkId: NetworkId) =>
  encode(pay(hashOf(networkId), undefined));
/** A payment someone else already signed, on a network. */
export const signedOn = (networkId: NetworkId) =>
  Buffer.from(
    algosdk.signTransaction(
      pay(hashOf(networkId), getNetworkConfig(networkId).genesisId, other.addr),
      other.sk
    ).blob
  ).toString('base64');
export const missingHash = encode(pay(undefined, undefined));
export const missingHashWithId = (networkId: NetworkId) =>
  encode(pay(undefined, getNetworkConfig(networkId).genesisId));
export const unknownHash = encode(
  pay(new Uint8Array(32).fill(7), 'another-v1.0')
);
/** The hash of one network with the genesis ID of another. */
export const hashWithIdOf = (hash: NetworkId, id: NetworkId) =>
  encode(pay(hashOf(hash), getNetworkConfig(id).genesisId));
export const undecodable = Buffer.from('not a transaction').toString('base64');
