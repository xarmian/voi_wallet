import nacl from 'tweetnacl';
import type { ChatKeyState } from '../chatKeyRecords';
import { keyToSendUnder, type SendKey } from './sendKey';
import type { AcceptedKey } from './trust';

export type MemberState =
  | Exclude<ChatKeyState, { kind: 'unchecked' }>
  | { kind: 'failed' }
  | (Extract<ChatKeyState, { kind: 'unchecked' }> & {
      listedSigner: string;
      authAddress: string;
    });
type Blocked = {
  kind: 'blocked';
  index: number;
  reason: 'none' | 'failed' | 'v1-only' | 'unchecked';
};

export function neededKeys(
  states: readonly MemberState[]
): Blocked | { kind: 'ready'; keys: Uint8Array[] } {
  const keys: Uint8Array[] = [];
  for (const [index, state] of states.entries()) {
    switch (state.kind) {
      case 'current':
        keys.push(state.publicKey);
        break;
      case 'out-of-date':
        keys.push(new Uint8Array(32));
        break;
      case 'unchecked':
        if (
          state.reason === 'falcon' ||
          state.authAddress === state.listedSigner
        )
          return { kind: 'blocked', index, reason: state.kind };
        keys.push(new Uint8Array(32));
        break;
      default:
        return { kind: 'blocked', index, reason: state.kind };
    }
  }
  return { kind: 'ready', keys };
}

export function compareKeys(
  states: readonly MemberState[],
  latest: AcceptedKey,
  auth: ReadonlyMap<string, string>
):
  | Blocked
  | { kind: 'send'; key: SendKey; keys: Uint8Array[] }
  | { kind: 'update'; keys: Uint8Array[] } {
  const count = latest.kind === 'opened' ? latest.keys.length : latest.count;
  if (states.length !== count)
    return {
      kind: 'blocked',
      index: Math.min(count, states.length),
      reason: 'failed',
    };
  const needed = neededKeys(states);
  if (needed.kind === 'blocked') return needed;
  if (
    latest.kind === 'opened' &&
    needed.keys.every((key, i) => nacl.verify(key, latest.keys[i]))
  ) {
    const send = keyToSendUnder(latest, auth);
    if (send) return { kind: 'send', key: send, keys: needed.keys };
  }
  return { kind: 'update', keys: needed.keys };
}
