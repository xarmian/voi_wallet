import type { ChatKeyPosition } from '../chatKeyRecords';
import type { KeyRing } from '../chatKeys';

export const MAX_GROUP_MEMBERS = 16;
export const MAX_GROUP_TEXT_BYTES = 635;
export const MAX_NAME_BYTES = 64;
export const MAX_NAME_CHARACTERS = 32;
export const SEALED_OVERHEAD = 24 + 16 + 32;

export interface Member {
  account: string;
  signer: string;
  chatKey: Uint8Array;
}

export interface GroupList {
  name: string;
  threshold: number;
  members: Member[];
}

export interface GroupNote extends ChatKeyPosition {
  txId: string;
  sender: string;
  receiver: string;
  time: number;
  note: string;
}

export type GroupRing = Pick<
  KeyRing,
  'accountAddress' | 'current' | 'previous' | 'complete' | 'revoked'
>;

export type KeyEnvelope = {
  type: 1 | 2 | 11;
  commit: Uint8Array;
  epk: Uint8Array;
  wraps: readonly Uint8Array[];
  sealed: Uint8Array;
};
export interface Proposal {
  window: 1 | 2;
  txns: readonly Uint8Array[];
  signatures: readonly Uint8Array[];
  description: string;
}
export type ProposalBody =
  | { type: 6; proposal: Proposal }
  | { type: 7; proposalId: Uint8Array; signatures: readonly Uint8Array[] }
  | { type: 8; proposalId: Uint8Array; reason: string }
  | { type: 9; proposalId: Uint8Array };

export type ChangeBody = { type: 10; proposal: Proposal; change: Uint8Array };
export type ProposalNote = ProposalBody | ChangeBody;
export type Envelope =
  | KeyEnvelope
  | { type: 3; group: string }
  | {
      type: 4 | 5 | ProposalNote['type'];
      keyId: Uint8Array;
      sealed: Uint8Array;
    };
export type GroupNoteType = Envelope['type'];
type CreateBody =
  | { type: 1; list: GroupList }
  | { type: 11; list: GroupList; raw?: Uint8Array };
type MemberControl =
  | ProposalNote
  | { type: 2; listId: Uint8Array; keys: Uint8Array[] }
  | { type: 4 };
export type ControlBody =
  CreateBody | (MemberControl & { listHash: Uint8Array });
export type Plaintext =
  | (CreateBody & { listHash: Uint8Array; raw: Uint8Array })
  | MemberControl
  | { type: 5; text: string };

export class GroupMemberUncheckedError extends Error {
  constructor(readonly account: string) {
    super("This member's chat key can't be checked on this device.");
    this.name = 'GroupMemberUncheckedError';
  }
}
export class GroupJoinPendingError extends Error {
  constructor() {
    super('Your request to join this group is waiting for confirmation.');
    this.name = 'GroupJoinPendingError';
  }
}

export class GroupKeyPendingError extends Error {
  constructor() {
    super("The group's key update is waiting for confirmation.");
    this.name = 'GroupKeyPendingError';
  }
}
