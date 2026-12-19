import { chain, disk, row, rows } from './reads';
import algosdk from 'algosdk';
import { randomBytes } from 'crypto';
import { getCrypto } from '@/platform';
import { NetworkService } from '@/services/network';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import {
  registerFreshAuthPrompter,
  withFreshAuth,
} from '@/services/secure/freshAuth';
import { runWipeResets } from '@/services/wipe/gate';
import { AccountType } from '@/types/wallet';
import { decodePayment, indexedPayment } from '../../__tests__/signedPayment';
import { KEY_REGISTRATION_PREFIX_V3 } from '../../chatKeyRecords';
import { deriveChatKey } from '../../chatKeys';
import messaging from '../../index';
import { createKeyRegistrationNote } from '../../keyRegistry';
import { messagingNetworkId } from '../../messagingNetwork';
import { GroupService } from '..';
import { approveProposal } from '../approve';
import { decodeNote, encodeNote } from '../codec';
import { open, unwrap } from '../groupKeys';
import { clearGroupSession, groupSession } from '../session';
import { updateAccountGroups } from '../storage';
import {
  a,
  b,
  c,
  bytes,
  creation,
  key,
  list,
  payment,
  update,
} from './fixtures';
import {
  bodies,
  carried,
  group,
  params,
  pay,
  signatures,
} from './proposalFixtures';

jest.setTimeout(30_000);

const owners = [a, b, c];
const submit = jest.fn((blob: Uint8Array) => {
  const tx = decodePayment(indexedPayment(blob, 31, chain.length));
  chain.push(tx);
  return { txId: tx.id, confirmed: true };
});
let unregister: () => void;

beforeEach(() => {
  runWipeResets();
  unregister = registerFreshAuthPrompter(async () => true);
  jest
    .spyOn(getCrypto(), 'getRandomBytes')
    .mockImplementation(async (length) => new Uint8Array(randomBytes(length)));
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    ...NetworkService.getInstance(),
    getSuggestedParams: async () => params,
    getCurrentNetworkId: messagingNetworkId,
    submitTransaction: submit,
  } as unknown as NetworkService);
});

afterEach(() => {
  unregister();
  clearGroupSession();
  messaging.clearKeyCache();
  jest.restoreAllMocks();
});

async function setup(index: number) {
  const owner = owners[index];
  const account = owner.addr;
  const proposer = owner === a ? b : a;
  const accounts = [
    {
      id: 'me',
      address: account,
      type: AccountType.STANDARD,
      backupVerified: true,
    },
  ];
  disk.set('voi_wallet_metadata', JSON.stringify({ accounts }));
  AccountSecureStorage['privateKeyCache'].set('me-biometric', {
    key: owner.sk.slice(),
    timestamp: Date.now(),
  });

  const members = list.members.map((member, i) => {
    const signer = owners[i];
    const auth = member.account;
    expect(signer.addr).toBe(auth);
    const chat = deriveChatKey(signer.sk.slice(0, 32), 'ed25519', auth);
    const record = JSON.stringify({ pk: chat.pk, auth, m: 'ed25519' });
    const v3 =
      KEY_REGISTRATION_PREFIX_V3 + Buffer.from(record).toString('base64');
    chain.push(
      payment(
        createKeyRegistrationNote(chat.publicKey),
        auth,
        auth,
        signer,
        10
      ),
      payment(v3, auth, auth, signer, 10, 3)
    );
    return { ...member, chatKey: chat.publicKey };
  });
  const { candidate } = creation({ ...list, members }, group, proposer.addr);
  chain.push(
    candidate(proposer),
    payment(encodeNote({ type: 3, group }), account, proposer.addr, proposer)
  );
  const ring = await messaging.getKeyRing(account);
  await GroupService.discover(ring, { known: new Set([proposer.addr]) });
  // Start joined, with no prior outgoing group notes from this account.
  await updateAccountGroups(account, ({ groups }) => {
    groups[group].state = 'joined';
  });
  const { create } = groupSession(ring).get(group)!;
  const transaction = pay();
  const [proposal] = bodies([transaction], proposer);
  rows.push(row(carried(create, proposal, proposer), 1));

  async function approve(maxFee: bigint) {
    const input = { account, group, id: transaction.txID(), maxFee };
    const result = await withFreshAuth('approve_group_payment', (cap) =>
      approveProposal(input, cap)
    );
    const notes = submit.mock.calls.map(([blob]) => {
      const { txn } = algosdk.decodeSignedTransaction(blob);
      expect(txn.sender.toString()).toBe(account);
      expect(txn.payment?.receiver.toString()).toBe(group);
      const fields = decodeNote(new TextDecoder().decode(txn.note));
      if (!fields || fields === 'unknown' || fields.type === 3)
        throw Error('Expected a group note');
      return { fields, txId: txn.txID() };
    });
    expect(result.txId).toBe(notes.at(-1)?.txId);
    return notes.map((note) => note.fields);
  }

  function expectApproval(
    note: Parameters<typeof open>[0],
    secret: Uint8Array
  ) {
    expect(open(note, group, account, secret, create.listHash)).toEqual({
      type: 7,
      proposalId: transaction.rawTxID(),
      signatures: signatures([transaction], owner),
    });
  }
  return { approve, expectApproval, create, ring, proposer };
}

it.each(list.members.map((_, index) => index))(
  'approves a payment proposal from the member at index %i through the real note send',
  async (index) => {
    const { approve, expectApproval } = await setup(index);
    const notes = await approve(1000n);
    expect(notes.map((note) => note.type)).toEqual([7]);
    expectApproval(notes[0], key);
  }
);

it("posts the key update and then the approval when the approver's device must rekey first", async () => {
  const { approve, expectApproval, create, ring, proposer } = await setup(0);
  // Only the approver's wrap is unreadable, and the proposal predates this update.
  const { fields } = update(create, 11, proposer);
  fields.wraps[0] = bytes(70, 48);
  expect(
    unwrap(ring.current.secretKey, fields.epk, fields.commit, fields.wraps)
  ).toBeNull();
  chain.push(payment(encodeNote(fields), group, proposer.addr, proposer, 25));

  const notes = await approve(2000n);
  expect(notes.map((note) => note.type)).toEqual([2, 7]);
  const [replacement, approval] = notes;
  if (replacement.type !== 2) throw Error('Expected a key update');
  const secret = unwrap(
    ring.current.secretKey,
    replacement.epk,
    replacement.commit,
    replacement.wraps
  );
  if (!secret) throw Error('Expected a readable replacement key');
  expectApproval(approval, secret);
});
