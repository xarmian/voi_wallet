import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import nacl from 'tweetnacl';
import { assertUsableSecret } from '../chatKeys';
import { encodeNote } from './codec';
import { context, seal } from './groupKeys';
import { isOpenedKey, type OpenedKey } from './trust';
import { MAX_GROUP_TEXT_BYTES, type ProposalBody } from './types';

// TypeScript's private constructor is erased at runtime.
const authorized = Symbol('authorized');

export class SendKey {
  readonly #opened: OpenedKey;
  private constructor(opened: OpenedKey, token: typeof authorized) {
    if (token !== authorized) throw Error('Missing group signer check');
    this.#opened = opened;
  }
  static keyToSendUnder(
    key: OpenedKey,
    auth: ReadonlyMap<string, string>
  ): SendKey | null {
    return isOpenedKey(key) && auth.get(key.note.sender) === key.note.signer
      ? new SendKey(key, authorized)
      : null;
  }
  static sealProposal(
    sendKey: SendKey,
    sender: string,
    body: ProposalBody,
    nonce: Uint8Array
  ) {
    const { groupKey, keyId, listHash, note } = sendKey.#opened;
    return encodeNote({
      type: body.type,
      keyId,
      sealed: seal(
        { ...body, listHash },
        note.receiver,
        sender,
        groupKey,
        nonce
      ),
    });
  }
  static sealMessage(
    sendKey: SendKey,
    sender: string,
    text: string,
    nonce: Uint8Array
  ): string {
    const { groupKey, keyId, commit, listHash, note } = sendKey.#opened;
    assertUsableSecret(groupKey);
    const bytes = utf8ToBytes(text);
    if (bytes.length > MAX_GROUP_TEXT_BYTES)
      throw Error('Group message is too long');
    const digest = context(5, note.receiver, sender, commit, listHash);
    const plain = concatBytes(digest, Uint8Array.of(0), bytes);
    return encodeNote({
      type: 5,
      keyId,
      sealed: concatBytes(nonce, nacl.secretbox(plain, nonce, groupKey)),
    });
  }
}
export const { keyToSendUnder, sealMessage, sealProposal } = SendKey;
