import algosdk from 'algosdk';
import { concatBytes } from '@noble/hashes/utils';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import {
  MAX_GROUP_MEMBERS,
  MAX_GROUP_TEXT_BYTES,
  MAX_NAME_BYTES,
  SEALED_OVERHEAD,
  type Envelope,
} from './types';

export const GROUP_NOTE_PREFIX = 'voi-grp:v1:';
const KEY_HEADER = 3 + 32 + 32 + 1;
const WRAP_SIZE = 48;
const ID_HEADER = 3 + 16;

const encodedSize = (bytes: number) =>
  GROUP_NOTE_PREFIX.length + 4 * Math.ceil(bytes / 3);
const listSize = (count: number) => 2 + count * 96;
const inviteSize = 3 + 32;
export const INVITE_NOTE_SIZE = encodedSize(inviteSize);
export function creationNoteSize(count: number, nameBytes: number) {
  return encodedSize(
    KEY_HEADER +
      count * WRAP_SIZE +
      SEALED_OVERHEAD +
      listSize(count) +
      nameBytes
  );
}

function validSize(type: number, length: number, n = 0) {
  const payloadSize = length - ID_HEADER - SEALED_OVERHEAD;
  switch (type) {
    case 1:
    case 11:
    case 2: {
      if (n < 2 || n > MAX_GROUP_MEMBERS) return false;
      const payload = length - KEY_HEADER - n * WRAP_SIZE - SEALED_OVERHEAD;
      if (type === 2) return payload === 16 + n * 32;
      const name = payload - listSize(n);
      return name >= 1 && name <= MAX_NAME_BYTES;
    }
    case 3:
      return length === inviteSize;
    case 4:
      return length === ID_HEADER + SEALED_OVERHEAD;
    case 5: {
      const textAndReply = length - ID_HEADER - SEALED_OVERHEAD - 1;
      return textAndReply >= 0 && textAndReply <= MAX_GROUP_TEXT_BYTES + 32;
    }
    case 10:
      return (
        payloadSize >= 1 + 2 + 1 + 64 + 2 + 195 + 1 &&
        encodedSize(length) <= 4096
      );
    case 6:
      return payloadSize >= 2 + 2 + 1 + 64 + 1 && encodedSize(length) <= 4096;
    case 7:
      return payloadSize === 96 || payloadSize === 160;
    case 8:
      return payloadSize >= 32 && payloadSize <= 172;
    case 9:
      return payloadSize === 32;
    default:
      return false;
  }
}

export function noteHeader(type: Envelope['type']) {
  return Uint8Array.of(type, 0, 0);
}

export function encodeNote(note: Envelope): string {
  const header = noteHeader(note.type);
  let data: Uint8Array;
  let count = 0;
  if ('wraps' in note) {
    count = note.wraps.length;
    if (
      note.commit.length !== 32 ||
      note.epk.length !== 32 ||
      note.wraps.some((w) => w.length !== WRAP_SIZE)
    )
      throw Error('Invalid group key fields');
    data = concatBytes(
      header,
      note.commit,
      note.epk,
      Uint8Array.of(count),
      ...note.wraps,
      note.sealed
    );
  } else if (note.type === 3) {
    data = concatBytes(header, algosdk.decodeAddress(note.group).publicKey);
  } else {
    if (note.keyId.length !== 16) throw Error('Invalid key ID');
    data = concatBytes(header, note.keyId, note.sealed);
  }
  if (!validSize(note.type, data.length, count))
    throw Error('Invalid group note size');
  return GROUP_NOTE_PREFIX + encodeBase64(data);
}

export function decodeNote(input: unknown): Envelope | 'unknown' | null {
  if (typeof input !== 'string' || input.length > 4096) return null;
  if (!input.startsWith(GROUP_NOTE_PREFIX))
    return /^voi-grp:v[0-9]{1,4}:/.test(input) ? 'unknown' : null;
  try {
    const base64 = input.slice(GROUP_NOTE_PREFIX.length);
    const data = decodeBase64(base64);
    if (data.length < 3 || encodeBase64(data) !== base64) return null;
    if (data[1] !== 0 || data[2] !== 0) return 'unknown';
    const type = data[0];
    // Older readers retained only the header of an unknown proposal.
    if ((type === 6 || type === 10) && data.length < ID_HEADER)
      return 'unknown';
    if (type < 1 || type > 11) return 'unknown';
    const count = data[KEY_HEADER - 1];
    if (!validSize(type, data.length, count)) return null;
    switch (type) {
      case 1:
      case 11:
      case 2: {
        const wraps = Array.from({ length: count }, (_, i) =>
          data.slice(
            KEY_HEADER + i * WRAP_SIZE,
            KEY_HEADER + (i + 1) * WRAP_SIZE
          )
        );
        return {
          type,
          commit: data.slice(3, 35),
          epk: data.slice(35, 67),
          wraps,
          sealed: data.slice(KEY_HEADER + count * WRAP_SIZE),
        };
      }
      case 3:
        return { type, group: algosdk.encodeAddress(data.slice(3)) };
      case 4:
      case 5:
      case 6:
      case 7:
      case 8:
      case 9:
      case 10:
        return {
          type,
          keyId: data.slice(3, ID_HEADER),
          sealed: data.slice(ID_HEADER),
        };
      default:
        return null;
    }
  } catch {
    return null;
  }
}
