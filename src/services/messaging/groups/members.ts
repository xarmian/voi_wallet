import nacl from 'tweetnacl';
import type { ChatKeyState } from '../chatKeyRecords';
import { keyToSendUnder, type SendKey } from './sendKey';
import type { AcceptedKey } from './trust';

import type { GroupList } from './types';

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
  latest: AcceptedKey | undefined,
  auth: ReadonlyMap<string, string>
):
  | Blocked
  | { kind: 'send'; key: SendKey; keys: Uint8Array[] }
  | { kind: 'update'; keys: Uint8Array[] } {
  if (!latest) {
    const needed = neededKeys(states);
    return needed.kind === 'blocked'
      ? needed
      : { kind: 'update', keys: needed.keys };
  }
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

interface MemberCheck {
  authAddress: string;
  canApprove: boolean;
  chatKey?: Uint8Array;
}
export interface MemberAlert {
  account: string;
  kind: 'ok' | 'self' | 'changed' | 'cantApprove' | 'noChatKey';
  signer?: string;
  chatKey?: Uint8Array;
  proposalId?: string;
}
export function memberAlerts(
  list: GroupList,
  own: string,
  checks: ReadonlyMap<string, MemberCheck>,
  waiting: ReadonlyMap<string, string> = new Map()
): MemberAlert[] {
  return list.members.map(({ account, signer }) => {
    const state = checks.get(account);
    if (!state || state.authAddress === signer) return { account, kind: 'ok' };
    return {
      account,
      kind:
        account === own
          ? 'self'
          : !state.canApprove
            ? 'cantApprove'
            : !state.chatKey
              ? 'noChatKey'
              : 'changed',
      signer: state.authAddress,
      chatKey: state.chatKey,
      proposalId: waiting.get(account),
    };
  });
}
