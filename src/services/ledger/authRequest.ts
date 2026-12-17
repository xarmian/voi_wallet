import { sha256 } from '@noble/hashes/sha256';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import {
  LedgerAccountError,
  LedgerAppNotOpenError,
  LedgerUserRejectedError,
} from '@/types/wallet';
import { getDerivationPath } from './derivationPath';

export const CLA = 0x80;
export const INS_SIGN_ARBITRARY_DATA = 0x10;
export const P1_INIT = 0x00;
export const P1_ADD = 0x01;
export const P1_LAST = 0x02;
export const SCOPE_AUTH = 0x01;
export const ENCODING_BASE64 = 0x01;
export const CHUNK_SIZE = 250;
export const WRONG_ACCOUNT_COPY =
  "This Ledger doesn't hold the key for this account. Connect the Ledger you added it with.";

export interface LedgerAuthRequest {
  derivationIndex: number;
  signerPublicKey: Uint8Array;
  data: Uint8Array;
  domain: string;
  requestId: Uint8Array;
  authData: Uint8Array;
}

// Arbitrary signing takes all five path components in little-endian order.
export function encodeHdPath(index: number): Uint8Array {
  getDerivationPath(index);
  const path = new Uint8Array(20);
  const view = new DataView(path.buffer);
  view.setUint32(0, 0x8000002c, true);
  view.setUint32(4, 0x8000011b, true);
  view.setUint32(8, 0x80000000 + index, true);
  return path;
}

function sized(value: Uint8Array) {
  return concatBytes(
    Uint8Array.of(value.length >>> 8, value.length & 255),
    value
  );
}
export function encodeAuthPayload({
  signerPublicKey,
  data,
  domain,
  requestId,
  authData,
}: LedgerAuthRequest): Uint8Array {
  if (signerPublicKey.length !== 32 || !signerPublicKey.some(Boolean))
    throw Error('Invalid Ledger auth request: signerPublicKey');
  if (
    !data.length ||
    data.length > 511 ||
    data.some((byte) => byte < 32 || byte > 126)
  )
    throw Error('Invalid Ledger auth request: data');
  if (!domain.length || domain.length > 255 || /[^!-~]/.test(domain))
    throw Error('Invalid Ledger auth request: domain');
  if (requestId.length > 255)
    throw Error('Invalid Ledger auth request: requestId');
  const domainBytes = utf8ToBytes(domain);
  if (
    authData.length < 32 ||
    authData.length > 256 ||
    !sha256(domainBytes).every((byte, i) => byte === authData[i])
  )
    throw Error('Invalid Ledger auth request: authData');
  return concatBytes(
    signerPublicKey,
    Uint8Array.of(SCOPE_AUTH, ENCODING_BASE64),
    sized(data),
    sized(domainBytes),
    sized(requestId),
    sized(authData)
  );
}
export function buildAuthApdus(request: LedgerAuthRequest) {
  const frames = [{ p1: P1_INIT, data: encodeHdPath(request.derivationIndex) }];
  const payload = encodeAuthPayload(request);
  for (let i = 0; i < payload.length; i += CHUNK_SIZE) {
    const end = i + CHUNK_SIZE;
    frames.push({
      p1: end >= payload.length ? P1_LAST : P1_ADD,
      data: payload.subarray(i, end),
    });
  }
  return frames;
}
export function authSignedMessage(
  data: Uint8Array,
  authData: Uint8Array
): Uint8Array {
  return concatBytes(sha256(data), sha256(authData));
}

export function authStatusError(statusCode: number): Error {
  switch (statusCode) {
    case 0x6986:
      return new LedgerUserRejectedError(
        'Chat key request rejected on Ledger. Nothing was saved.'
      );
    case 0x6d00:
      return new LedgerAccountError(
        "This Ledger's Algorand app can't create chat keys. Update the Algorand app in Ledger Live, then try again.",
        'LEDGER_APP_VERSION_UNSUPPORTED'
      );
    case 0x6e00:
    case 0x6e01:
    case 0x6511:
      return new LedgerAppNotOpenError('Open the Algorand app on your Ledger.');
    case 0x5515:
    case 0x6982:
      return new LedgerAccountError(
        'Ledger device is locked',
        'LEDGER_DEVICE_LOCKED'
      );
    case 0x698a:
      return new LedgerAccountError(WRONG_ACCOUNT_COPY, 'LEDGER_WRONG_ACCOUNT');
    default:
      return new LedgerAccountError(
        `The Ledger couldn't read the chat key request. Nothing was signed. (0x${statusCode.toString(16).padStart(4, '0')})`,
        'LEDGER_AUTH_REQUEST_INVALID'
      );
  }
}
