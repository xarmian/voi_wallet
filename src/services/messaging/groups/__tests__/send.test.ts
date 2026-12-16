import {
  chain,
  disk,
  known,
  lastRound,
  noteText,
  row,
  rows,
  search,
  text,
  deferred,
} from './reads';
import algosdk from 'algosdk';
import { randomBytes } from 'crypto';
import { getCrypto } from '@/platform';
import { makeAccount, type TestAccount } from '@/__tests__/fixtures/algorand';
import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  deriveFalcon,
  signWithEntropy,
} from '@/services/secure/falcon/falconKeys';
import * as readiness from '@/services/secure/falcon/falconReady';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { TransactionService } from '@/services/transactions';
import { runWipeResets } from '@/services/wipe/gate';
import { TransactionRejectedError } from '@/types/network';
import { AccountType } from '@/types/wallet';
import messaging from '../../index';
import {
  decodePayment,
  indexedPayment,
  programRecords,
} from '../../__tests__/signedPayment';
import { KEY_REGISTRATION_PREFIX_V3 } from '../../chatKeyRecords';
import { deriveChatKey } from '../../chatKeys';
import { createKeyRegistrationNote } from '../../keyRegistry';
import { messagingNetworkId } from '../../messagingNetwork';
import * as proofs from '../../txnProof';
import { checkSend } from '../sendReads';
import * as sendKeys from '../sendKey';
import { MessageFeeChangedError } from '../../types';
import { GroupService } from '..';
import { decodeNote, encodeNote } from '../codec';
import { open, seal, unwrap } from '../groupKeys';
import { clearGroupSession, groupSession, openGroupSession } from '../session';
import {
  readAccountGroups,
  readGroup,
  readJoinedGroups,
  updateAccountGroups,
  updateMembership,
} from '../storage';
import {
  acceptKeyUpdate,
  checkListForJoin,
  payment as toRow,
  type AcceptedCreate,
} from '../trust';
import {
  GroupKeyPendingError,
  GroupMemberUncheckedError,
  type GroupList,
} from '../types';
import {
  a,
  b,
  c,
  auth,
  bytes,
  creation,
  key,
  nonce,
  outsider,
  payment,
  update,
} from './fixtures';

import {
  proposal,
  rekey as groupRekey,
  addressOf,
  hash,
} from './changeFixtures';
import { sendGroupInvites } from '../send';

// Real signatures in JavaScript: over 5 s on a busy machine.
jest.setTimeout(30_000);

const network = getNetworkConfig(messagingNetworkId());
const params = {
  flatFee: false,
  fee: 0n,
  minFee: 1000n,
  firstValid: 30n,
  lastValid: 130n,
  genesisID: network.genesisId,
  genesisHash: algosdk.base64ToBytes(network.genesisHash),
};
const entropy = bytes(9);
let falcon: ReturnType<typeof deriveFalcon>;
const submit = jest.fn();
const suggested = jest.fn();
const rekey = jest.fn();
const lookup = jest.fn();
const signers = new Map<string, string>();
let sign: jest.SpyInstance;
let round: number;
let group: string;
let create: AcceptedCreate;
const own = b.addr;
const derive = (owner: TestAccount, signer = owner) =>
  deriveChatKey(signer.sk.slice(0, 32), 'ed25519', owner.addr);
const ownRing = {
  accountAddress: own,
  current: derive(b),
  previous: [],
  complete: true,
  revoked: false,
};
const prepare = () => GroupService.prepareSend(own, group);
const send = (maxFee = 1000n, content = text) =>
  GroupService.sendGroupMessage(own, group, content, maxFee);
const join = (maxFee = 1000n) => GroupService.joinGroup(own, group, maxFee);
const v3 = (pk: string, signer: string, m = 'ed25519') =>
  KEY_REGISTRATION_PREFIX_V3 +
  Buffer.from(JSON.stringify({ pk, auth: signer, m })).toString('base64');

function register(
  owner: TestAccount,
  signer = owner,
  at = 10,
  chat = derive(owner, signer)
) {
  if (owner !== signer) signers.set(owner.addr, signer.addr);
  chain.push(
    payment(
      createKeyRegistrationNote(chat.publicKey),
      owner.addr,
      owner.addr,
      signer,
      at
    )
  );
  const proof = payment(
    v3(chat.pk, signer.addr),
    owner.addr,
    owner.addr,
    signer,
    at,
    3
  );
  chain.push(proof);
  return proof;
}

const fixtures = new Map<
  number,
  { group: string; txs: Uint8Array[]; saved: Map<string, string> }
>();
async function setup(size = 3, joined = true) {
  const fixture = fixtures.get(size);
  if (fixture) {
    group = fixture.group;
    for (const tx of fixture.txs)
      chain.push(
        algosdk.decodeMsgpack(
          new Uint8Array(tx),
          algosdk.indexerModels.Transaction
        )
      );
    for (const [k, v] of fixture.saved) disk.set(k, v);
    await GroupService.discover(ownRing, known);
  } else {
    const owners = [
      a,
      b,
      c,
      ...Array.from({ length: size - 3 }, (_, i) => makeAccount('member' + i)),
    ];
    const members = owners.map((owner) => {
      register(owner);
      return {
        account: owner.addr,
        signer: owner.addr,
        chatKey: derive(owner).publicKey,
      };
    });
    const {
      invite,
      candidate,
      group: address,
    } = creation({ name: 'Travel', threshold: 2, members });
    group = address;
    chain.push(invite, candidate());
    await GroupService.discover(ownRing, known);
    fixtures.set(size, {
      group,
      txs: chain.map((t) => algosdk.encodeMsgpack(t)),
      saved: new Map(disk),
    });
  }
  create = groupSession(ownRing).get(group)!.create;
  if (joined)
    await updateAccountGroups(own, (data) => {
      data.groups[group].state = 'joined';
    });
  search.mockClear();
  rekey.mockClear();
}

function publish(blob: Uint8Array) {
  const tx = decodePayment(indexedPayment(blob, ++round, 7));
  chain.push(tx);
  return { txId: tx.id, confirmed: true };
}
function signed(i = 0) {
  const [blob] = submit.mock.calls[i];
  return algosdk.decodeSignedTransaction(blob);
}
function fieldsAt(i = 0) {
  const fields = decodeNote(new TextDecoder().decode(signed(i).txn.note));
  if (!fields || fields === 'unknown' || fields.type === 3)
    throw Error('Invalid group payment');
  return fields;
}
function expectMessage(secret: Uint8Array, i = 0) {
  expect(open(fieldsAt(i), group, own, secret, create.listHash)).toEqual({
    type: 5,
    text,
  });
}
function updated(i = 0, chat = ownRing.current) {
  const fields = fieldsAt(i);
  if (fields.type !== 2) throw Error('Expected a key update');
  const secret = unwrap(
    chat.secretKey,
    fields.epk,
    fields.commit,
    fields.wraps
  );
  if (!secret) throw Error('Missing wrap');
  const body = open(fields, group, own, secret, create.listHash);
  if (body?.type !== 2) throw Error('Invalid update');
  expect(body.listId).toEqual(create.listHash.slice(0, 16));
  expectMessage(secret, i + 1);
  return { secret, fields, keys: body.keys };
}
async function refused(action: () => Promise<unknown>, alreadySigned = 0) {
  const error = await action().catch((e: unknown) => e);
  expect(sign).toHaveBeenCalledTimes(alreadySigned);
  expect(submit).toHaveBeenCalledTimes(alreadySigned);
  expect(error).toBeInstanceOf(Error);
  return error as Error;
}

beforeAll(async () => {
  await readiness.whenFalconReady();
  falcon = deriveFalcon(entropy);
  // Jest has no native random source. Supply Node's CSPRNG to the Expo adapter.
  getCrypto().getRandomBytes = async (n) => new Uint8Array(randomBytes(n));
});
beforeEach(() => {
  runWipeResets();
  AppLockSignal.setUnlocked(true);
  const accounts = [
    {
      id: 'me',
      address: own,
      type: AccountType.STANDARD,
      backupVerified: true,
    },
    {
      id: 'pq',
      address: falcon.address,
      type: AccountType.FALCON,
      scheme: 'f1',
      salt: falcon.salt,
      backupVerified: true,
    },
  ];
  disk.set('voi_wallet_metadata', JSON.stringify({ accounts }));
  // Start with an unlocked test wallet. The signer still resolves and checks each key.
  const cache = AccountSecureStorage['privateKeyCache'];
  cache.set('me-biometric', { key: b.sk.slice(), timestamp: Date.now() });
  cache.set('pq-biometric', { key: entropy.slice(), timestamp: Date.now() });
  round = 30;
  signers.clear();
  // The waits between indexer reads take no time here.
  const timeout = global.setTimeout;
  jest
    .spyOn(global, 'setTimeout')
    .mockImplementation(((run: () => void, ms?: number) =>
      timeout(run, ms === 1000 ? 0 : ms)) as typeof setTimeout);
  sign = jest.spyOn(SecureKeyManager, 'signTransaction');
  suggested.mockReset().mockResolvedValue(params);
  submit.mockReset().mockImplementation(publish);
  rekey.mockReset().mockImplementation(async (address: string) => ({
    isRekeyed: signers.has(address),
    authAddress: signers.get(address),
  }));
  lookup.mockReset().mockImplementation(async (id: string) => ({
    transaction: chain.find((t) => t.id === id),
    currentRound: BigInt(round),
  }));
  const indexer = NetworkService.getInstance().getIndexerClient();
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    getLastRound: lastRound,
    getSuggestedParams: suggested,
    submitTransaction: submit,
    getAccountRekeyInfo: rekey,
    getCurrentNetworkId: messagingNetworkId,
    getIndexerClient: () => ({
      ...indexer,
      lookupTransactionByID: (id: string) => ({ do: () => lookup(id) }),
      makeHealthCheck: () => ({ do: async () => ({ round: BigInt(round) }) }),
    }),
  } as unknown as NetworkService);
});
afterEach(() => {
  clearGroupSession();
  messaging.clearKeyCache();
  jest.restoreAllMocks();
});

it('refuses to prepare a send under another create in the same round', async () => {
  await setup();
  await updateAccountGroups(own, ({ groups }) => {
    groups[group].createIntra = 3;
  });
  await expect(prepare()).rejects.toThrow('Group unavailable');
});

it.each(['cached', 'saved'])(
  'skips the list check for a %s invite at another create position',
  async (source) => {
    await setup(3, false);
    await updateAccountGroups(own, ({ groups }) => {
      groups[group].createIntra = 3;
    });
    if (source === 'saved') clearGroupSession();

    const result = await GroupService.openInvite(ownRing, group);
    expect(rekey).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: 'retry' });
  }
);

it.each(['cached', 'saved'])(
  'skips the list check for a %s invite whose record names no create position',
  async (source) => {
    await setup(3, false);
    await updateAccountGroups(own, ({ groups }) => {
      delete groups[group].createIntra;
    });
    if (source === 'saved') clearGroupSession();

    const result = await GroupService.openInvite(ownRing, group);
    expect(rekey).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: 'retry' });
  }
);

it('refuses to join from an invite record that names no create position', async () => {
  await setup(3, false);
  await updateAccountGroups(own, ({ groups }) => {
    delete groups[group].createIntra;
  });
  await expect(join()).rejects.toThrow('Group unavailable');
  expect(submit).not.toHaveBeenCalled();
});

it('keeps the create position when a signed accept confirms a join', async () => {
  await setup(3, false);
  expect(await join()).toMatchObject({ confirmed: true });
  expect((await readAccountGroups(own)).groups[group]).toMatchObject({
    state: 'joined',
    createIntra: create.note.intra,
  });
});

it('includes a group in push right after a confirmed join, before another sync', async () => {
  await setup(3, false);
  expect(await join()).toMatchObject({ confirmed: true });
  expect((await readAccountGroups(own)).groups[group].member).toBe(true);
  clearGroupSession();
  expect((await readJoinedGroups([own], true))?.get(own)).toEqual([
    { address: group, muted: false },
  ]);
});
it('replaces a membership set read before this account was added once its join is confirmed', async () => {
  await setup(3, false);
  updateMembership(group, [a.addr, c.addr]);
  expect(await join()).toMatchObject({ confirmed: true });
  expect((await readJoinedGroups([own], true))?.get(own)).toEqual([
    { address: group, muted: false },
  ]);
});

it('signs one zero payment under the original key when nobody changed', async () => {
  await setup();
  expect(await prepare()).toEqual({
    total: 1000n,
    needsUpdate: false,
    leftOut: [],
  });
  expect(sign).not.toHaveBeenCalled();
  await send();
  expect(submit).toHaveBeenCalledTimes(1);
  const { txn } = signed();
  expect(txn.payment?.amount).toBe(0n);
  expect(txn.payment?.receiver.toString()).toBe(group);
  expect(txn.fee).toBe(1000n);
  expectMessage(key);
  expect(await proofs.checkPaymentSignature(chain.at(-1)!, own)).toBe('valid');
});
it.each(['context', 'list-id'])(
  'verifies an update with a bad %s only once across sends',
  async (reason) => {
    await setup();
    const { fields, next } = update(create);
    if (reason === 'context') fields.sealed[0] ^= 1;
    else
      fields.sealed = seal(
        {
          type: 2,
          listHash: create.listHash,
          listId: bytes(77, 16),
          keys: create.keys,
        },
        group,
        a.addr,
        next,
        nonce
      );
    const tx = payment(encodeNote(fields), group, a.addr, a, 21);
    chain.push(tx);
    const verify = jest.spyOn(proofs, 'checkPaymentSignature');
    await send();
    await send();
    expectMessage(key);
    expectMessage(key, 1);
    expect(verify.mock.calls.filter(([t]) => t.id === tx.id)).toHaveLength(1);
  }
);

it('retries an update after the node names its signer', async () => {
  await setup();
  const change = update(create);
  const tx = change.txn(outsider);
  chain.push(tx);
  const verify = jest.spyOn(proofs, 'checkPaymentSignature');
  await send();
  expectMessage(key);
  expect(verify).toHaveBeenCalledWith(tx, a.addr);
  register(a, outsider, 23, derive(a));
  await send();
  expect(verify).toHaveBeenCalledWith(tx, outsider.addr);
  expectMessage(change.next, 1);
});

it('stops before signing if a new key is accepted just after sealing', async () => {
  await setup();
  await prepare();
  const ring = await messaging.getKeyRing(own);
  const live = groupSession(ring).get(group)!;
  const change = await acceptKeyUpdate(
    update(live.create).txn(),
    live.create,
    ring,
    auth
  );
  if (change.kind !== 'opened') throw Error('Expected an open key');
  const sealMessage = sendKeys.sealMessage;
  jest.spyOn(sendKeys, 'sealMessage').mockImplementationOnce((...args) => {
    const note = sealMessage(...args);
    live.keys.push(change);
    return note;
  });
  expect((await refused(send)).message).toContain(
    'Group key changed. Try again.'
  );
  expect(live.keys).toContain(change);
});

it('rejects a forged update wrapped to all real members before choosing a send key', async () => {
  await setup();
  const forged = update(create);
  chain.push(forged.txn(outsider));
  await send();
  expectMessage(key);
  expect(open(fieldsAt(), group, own, forged.next, create.listHash)).toBeNull();
  expect((await readGroup(group))?.file.keyUpdates).toHaveLength(0);
});
it('uses the higher position in the same round, including after reopening from disk', async () => {
  await setup();
  const newest = update(create, 13);
  chain.push(newest.txn(a, 5), update(create).txn(a, 2));
  await send();
  expectMessage(newest.next);
  clearGroupSession();
  chain.splice(-3);
  await send();
  expectMessage(newest.next, 1);
  expect(
    search.mock.calls
      .filter(([q]) => q.prefix.endsWith('AgAA'))
      .map(([q]) => q.min)
  ).toEqual([20, 21]);
});
it.each(['create', 'update'])(
  'replaces a readable %s signed by a former key even if every slot matches',
  async (which) => {
    await setup();
    if (which === 'update') chain.push(update(create).txn());
    register(a, outsider, 23, derive(a));
    expect(await prepare()).toEqual({
      total: 2000n,
      leftOut: [],
      needsUpdate: true,
    });
    const keys = (await readGroup(group))!.file.keyUpdates;
    expect(keys).toHaveLength(which === 'update' ? 1 : 0);
    await send(2000n);
    expect(updated().keys).toEqual(create.keys);
    expect(
      open(
        fieldsAt(1),
        group,
        own,
        which === 'update' ? bytes(11) : key,
        create.listHash
      )
    ).toBeNull();
  }
);
it('never uses an update supplied by MIMIR or planted in a saved chunk after restart', async () => {
  await setup();
  const forged = update(create).txn();
  const accepted = payment(
    encodeNote({
      type: 4,
      keyId: create.keyId,
      sealed: seal(
        { type: 4, listHash: create.listHash },
        group,
        a.addr,
        key,
        nonce
      ),
    }),
    group
  );
  rows.push(row(accepted, 1), row(forged, 2));
  await GroupService.syncGroup(ownRing, group);
  await send();
  expectMessage(key);
  const path = '@messages/groups/notes/' + group + '/0';
  expect(disk.has(path)).toBe(true);
  disk.set(path, JSON.stringify([toRow(forged)]));
  clearGroupSession();
  await GroupService.syncGroup(ownRing, group);
  await send();
  expectMessage(key, 1);
});
it('keeps a current member included and seals the update to the new key before sending', async () => {
  await setup();
  register(c, outsider, 25);
  expect(await prepare()).toEqual({
    total: 2000n,
    leftOut: [],
    needsUpdate: true,
  });
  await send(2000n);
  const { secret, fields, keys } = updated();
  const next = derive(c, outsider);
  expect(keys[2]).toEqual(next.publicKey);
  expect(
    unwrap(next.secretKey, fields.epk, fields.commit, fields.wraps[2])
  ).toEqual(secret);
  expect(
    unwrap(derive(c).secretKey, fields.epk, fields.commit, fields.wraps)
  ).toBeNull();
  expect(signed().txn.fee + signed(1).txn.fee).toBe(2000n);
  expect((await readGroup(group))?.file.keyUpdates[0].txId).toBe(
    signed().txn.txID()
  );
});
it('leaves out an outdated key and restores its slot after registration without a second rekey', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  await send(2000n);
  const { keys, fields } = updated();
  expect(keys[2]).toEqual(bytes(0));
  expect(
    unwrap(derive(c).secretKey, fields.epk, fields.commit, fields.wraps)
  ).toBeNull();
  register(c, outsider, 35);
  await send(2000n);
  expect(updated(2).keys[2]).toEqual(derive(c, outsider).publicKey);
});
it('replaces a closed newest update even when an earlier key matches', async () => {
  await setup();
  const { fields } = update(create);
  fields.wraps[1] = bytes(70, 48);
  chain.push(payment(encodeNote(fields), group, a.addr, a, 25));
  expect(await prepare()).toEqual({
    total: 2000n,
    needsUpdate: true,
    leftOut: [],
  });
  await send(2000n);
  updated();
});
it.each([
  'auth',
  'records',
  'updates',
  'none',
  'v1',
  'bad proof',
  'own missing',
  'own unreadable',
  'unchecked without rekey',
])('refuses unsigned for %s', async (reason) => {
  await setup();
  const address = reason.startsWith('own') ? own : c.addr;
  const proof = chain.find(
    (t) =>
      t.sender === address && noteText(t).startsWith(KEY_REGISTRATION_PREFIX_V3)
  )!;
  if (reason === 'auth') rekey.mockResolvedValue({ unavailable: true });
  if (reason === 'records' || reason === 'updates') {
    const read = search.getMockImplementation()!;
    search.mockImplementation((q) =>
      (reason === 'records' ? q.address === c.addr : q.prefix.endsWith('AgAA'))
        ? Promise.reject(Error('offline'))
        : read(q)
    );
  }
  if (reason === 'none' || reason === 'own missing') {
    for (const tx of chain.slice())
      if (tx.sender === address) chain.splice(chain.indexOf(tx), 1);
  }
  if (reason === 'v1') chain.splice(chain.indexOf(proof), 1);
  if (reason === 'bad proof') proof.signature!.sig![0] ^= 1;
  if (reason === 'own unreadable') register(b, b, 25, derive(c));
  if (reason === 'unchecked without rekey') {
    chain.splice(chain.indexOf(proof), 1);
    register(c, c, 25, derive(c, outsider)).signature = undefined;
  }
  const error = await refused(() => send(2000n));
  if (reason === 'unchecked without rekey')
    expect(error).toBeInstanceOf(GroupMemberUncheckedError);
});
function claimedPayment(note: string, receiver: string, sender = a.addr) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver,
    amount: 0n,
    note: new TextEncoder().encode(note),
    suggestedParams: { ...params, flatFee: true, fee: 3000n },
  });
}

async function falconPayment(note: string, receiver = a.addr) {
  const blob = await signWithEntropy(entropy, claimedPayment(note, receiver));
  const tx = decodePayment(indexedPayment(blob, 30));
  expect(await proofs.checkPaymentSignature(tx, falcon.address)).toBe('valid');
  chain.push(tx);
}

it.each([false, true])(
  'stops for an unchecked Falcon claim matching the sealed key (Falcon update %s)',
  async (hasUpdate) => {
    await setup();
    signers.set(a.addr, falcon.address);
    await falconPayment(v3(derive(a).pk, falcon.address, 'falcon1024'));
    if (hasUpdate)
      await falconPayment(encodeNote(update(create).fields), group);
    jest.spyOn(readiness, 'whenFalconReady').mockResolvedValue(false);
    expect(await refused(() => send(2000n))).toBeInstanceOf(
      GroupMemberUncheckedError
    );
    expect((await readGroup(group))!.file.keyUpdates).toHaveLength(0);
  }
);

function inventMultisig(auth: string) {
  const tx = claimedPayment(v3(derive(c).pk, auth), c.addr, c.addr);
  const meta = { version: 1, threshold: 1, addrs: [outsider.addr, a.addr] };
  const { blob } = algosdk.signMultisigTransaction(tx, meta, outsider.sk);
  const { msig } = algosdk.decodeSignedTransaction(blob);
  chain.push(
    decodePayment({
      ...indexedPayment(blob, 30),
      'auth-addr': auth,
      signature: {
        multisig: {
          version: msig!.v,
          threshold: msig!.thr,
          subsignature: msig!.subsig.map(({ pk, s }) => ({
            'public-key': algosdk.bytesToBase64(pk),
            signature: s && algosdk.bytesToBase64(s),
          })),
        },
      },
    })
  );
}

function removeRegistration() {
  for (const tx of chain.slice())
    if (tx.sender === c.addr) chain.splice(chain.indexOf(tx), 1);
}

it.each([true, false])(
  'handles program-signed records with the valid registration present: %s',
  async (present) => {
    await setup();
    if (!present) removeRegistration();
    chain.push(...programRecords(c, derive(c).pk, derive(c, outsider).pk));
    if (!present) {
      expect(await refused(() => send(2000n))).toBeInstanceOf(
        GroupMemberUncheckedError
      );
      return;
    }
    await send();
    expect(submit).toHaveBeenCalledTimes(1);
    expectMessage(key);
  }
);

it('stops when only another signer has a registration and the listed signer is current', async () => {
  await setup();
  removeRegistration();
  register(c, outsider, 25);
  signers.delete(c.addr);
  await refused(() => send(2000n));
});

it('omits a member when the old signer claimed to register for the new one', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  chain.push(payment(v3(derive(c).pk, outsider.addr), c.addr, c.addr, c, 25));
  await send(2000n);
  expect(updated().keys[2]).toEqual(bytes(0));
});

it.each([c, outsider])(
  'counts a newer v1 from $addr only when that signer is current',
  async (signer) => {
    await setup();
    chain.push(
      payment(
        createKeyRegistrationNote(derive(c, outsider).publicKey),
        c.addr,
        c.addr,
        signer,
        25
      )
    );
    await send(2000n);
    if (signer === c) expect(updated().keys[2]).toEqual(bytes(0));
    else {
      expect(submit).toHaveBeenCalledTimes(1);
      expectMessage(key);
    }
  }
);

it('stops for an invented multisig claim matching the listed signer and sealed key', async () => {
  await setup();
  removeRegistration();
  inventMultisig(c.addr);
  expect(await refused(() => send(2000n))).toBeInstanceOf(
    GroupMemberUncheckedError
  );
});

it('omits a rekeyed member despite a matching multisig claim and checks again after registration', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  inventMultisig(outsider.addr);
  await send(2000n);
  const { keys, fields } = updated();
  expect(keys[2]).toEqual(bytes(0));
  expect(
    unwrap(derive(c).secretKey, fields.epk, fields.commit, fields.wraps)
  ).toBeNull();
  register(c, outsider, 35);
  await send(2000n);
  expect(updated(2).keys[2]).toEqual(derive(c, outsider).publicKey);
});

function measureConcurrency() {
  let active = 0,
    peak = 0;
  const read = rekey.getMockImplementation()!;
  rekey.mockImplementation(
    async (address: string, skip: boolean, fresh: boolean) => {
      if (!fresh) return read(address);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return read(address);
    }
  );
  return () => peak;
}
it('checks all auth addresses fresh eight at a time, caches only matching records and searches once per check', async () => {
  await setup(16);
  const peak = measureConcurrency();
  await prepare();
  await send();
  expect(peak()).toBe(8);
  const fresh = rekey.mock.calls
    .filter(([, , force]) => force)
    .map(([address]) => address);
  for (const { account } of create.list.members) {
    expect(fresh.filter((x) => x === account).length).toBeGreaterThanOrEqual(2);
    expect(
      search.mock.calls.filter(
        ([q]) => q.address === account && q.prefix === 'voi-msg-key:'
      )
    ).toHaveLength(1);
  }
  expect(
    search.mock.calls.filter(([q]) => q.prefix.endsWith('AgAA'))
  ).toHaveLength(2);
  clearGroupSession();
  await prepare();
  expect(search.mock.calls.filter(([q]) => q.address === c.addr)).toHaveLength(
    2
  );
});
it('rechecks the total after preparation and signs neither payment on a rise', async () => {
  await setup(8);
  const { total } = await prepare();
  signers.set(c.addr, outsider.addr);
  signers.set(a.addr, outsider.addr);
  const error = await refused(() => send(total));
  expect(error).toBeInstanceOf(MessageFeeChangedError);
  expect(error).toMatchObject({ fee: 2006n });
  expect(await prepare()).toEqual({
    total: 2006n,
    needsUpdate: true,
    leftOut: [a.addr, c.addr],
  });
});
it('checks the exact per-byte total before signing an update', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  suggested.mockResolvedValue({ ...params, fee: 10n });
  const { total } = await prepare();
  const error = await refused(() => send(total));
  expect(error).toBeInstanceOf(MessageFeeChangedError);
  const { fee } = error as MessageFeeChangedError;
  expect(fee).toBeGreaterThan(total);
  await send(fee);
  expect(signed().txn.fee + signed(1).txn.fee).toBe(fee);
});
it('stops if a member changes signer while the update confirms', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  submit.mockImplementationOnce((blob: Uint8Array) => {
    signers.set(a.addr, c.addr);
    return publish(blob);
  });
  await refused(() => send(2000n), 1);
  expect(fieldsAt().type).toBe(2);
});
it('returns the new total when the fee rises during the update build', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  suggested
    .mockResolvedValueOnce(params)
    .mockResolvedValue({ ...params, minFee: 1200n });
  const error = await refused(() => send(2000n));
  expect(error).toBeInstanceOf(MessageFeeChangedError);
  expect(error).toMatchObject({ fee: 2400n });
});
it('reports the combined cost if fees change after a confirmed update', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  submit.mockImplementationOnce((blob: Uint8Array) => {
    suggested.mockResolvedValue({ ...params, minFee: 1200n });
    return publish(blob);
  });
  const error = await refused(() => send(2000n), 1);
  expect(error).toBeInstanceOf(MessageFeeChangedError);
  expect(error).toMatchObject({ fee: 2200n });
});
it('rejects oversized UTF-8 before posting an update', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  await refused(() => send(2000n, 'é'.repeat(318)));
});
it.each(['seen', 'expired'])(
  'holds an unconfirmed update until %s',
  async (end) => {
    await setup();
    signers.set(c.addr, outsider.addr);
    submit.mockImplementationOnce((blob: Uint8Array) => ({
      txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
      confirmed: false,
    }));
    expect(await refused(() => send(2000n), 1)).toBeInstanceOf(
      GroupKeyPendingError
    );
    expect(fieldsAt().type).toBe(2);
    round = 130;
    expect(await refused(() => send(2000n), 1)).toBeInstanceOf(
      GroupKeyPendingError
    );
    if (end === 'seen') {
      round = 31;
      publish(submit.mock.calls[0][0]);
      await send();
      updated();
    } else {
      round++;
      suggested.mockResolvedValue({
        ...params,
        firstValid: 131n,
        lastValid: 231n,
      });
      await send(2000n);
      updated(1);
    }
  }
);
it('keeps an unresolved key pending if the indexer is unavailable', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: false,
  }));
  await refused(() => send(2000n), 1);
  const read = search.getMockImplementation()!;
  search.mockImplementation((q) =>
    q.prefix.endsWith('AgAA') ? Promise.reject(Error('offline')) : read(q)
  );
  expect(await refused(() => send(2000n), 1)).toBeInstanceOf(
    GroupKeyPendingError
  );
});
it('holds the group while its first update is being submitted', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  const entered = deferred(),
    release = deferred();
  submit.mockImplementationOnce(async (blob: Uint8Array) => {
    entered.resolve();
    await release.promise;
    return publish(blob);
  });
  const first = send(2000n);
  await Promise.race([entered.promise, first]);
  try {
    expect(await refused(() => send(2000n), 1)).toBeInstanceOf(
      GroupKeyPendingError
    );
  } finally {
    release.resolve();
    await first;
  }
  updated();
});
it.each(['missing', 'invalid'])(
  'never seals from local bytes when the confirmed update is %s on readback',
  async (reason) => {
    await setup();
    signers.set(c.addr, outsider.addr);
    submit.mockImplementationOnce((blob: Uint8Array) => {
      const result = publish(blob);
      if (reason === 'missing') chain.pop();
      else chain.at(-1)!.signature!.sig![0] ^= 1;
      return result;
    });
    await refused(() => send(2000n), 1);
    expect(fieldsAt().type).toBe(2);
    expect((await readGroup(group))?.file.keyUpdates).toHaveLength(0);
    await refused(() => send(2000n), 1);
  }
);
it('keeps an update from another member that landed just before its own', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  const other = update(create, 13);
  let theirs!: string;
  submit.mockImplementationOnce((blob: Uint8Array) => {
    const tx = payment(noteText(other.txn()), group, a.addr, a, ++round);
    theirs = tx.id!;
    chain.push(tx);
    return publish(blob);
  });
  await send(2000n);
  const { secret } = updated();
  expect(secret).not.toEqual(other.next);
  const saved = (await readGroup(group))!.file.keyUpdates.map((n) => n.txId);
  expect(saved).toEqual([theirs, signed().txn.txID()]);
});
it.each(['update', 'join'])(
  'waits for the indexer to show a confirmed %s',
  async (action) => {
    await setup(3, action === 'update');
    if (action === 'update') signers.set(c.addr, outsider.addr);
    let late: (typeof chain)[number] | undefined;
    let reads = 0;
    submit.mockImplementationOnce((blob: Uint8Array) => {
      const result = publish(blob);
      late = chain.pop();
      return result;
    });
    const show = () => {
      if (late && ++reads > 3) {
        chain.push(late);
        late = undefined;
      }
    };
    const read = search.getMockImplementation()!;
    search.mockImplementation((q) => {
      show();
      return read(q);
    });
    const look = lookup.getMockImplementation()!;
    lookup.mockImplementation((id: string) => {
      show();
      return look(id);
    });
    if (action === 'update') {
      await send(2000n);
      updated();
    } else {
      expect(await join()).toMatchObject({ confirmed: true });
      expect((await readAccountGroups(own)).groups[group].state).toBe('joined');
    }
  }
);
it('frees the group when the network refuses its key update', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  submit.mockRejectedValueOnce(new TransactionRejectedError('', 'overspend'));
  const error = await refused(() => send(2000n), 1);
  expect(error.message).toMatch(/overspend/);
  await send(2000n);
  updated(1);
});
it('holds the group when a key update may have been sent', async () => {
  await setup();
  signers.set(c.addr, outsider.addr);
  submit.mockRejectedValueOnce(Error('timeout'));
  await refused(() => send(2000n), 1);
  expect(await refused(() => send(2000n), 1)).toBeInstanceOf(
    GroupKeyPendingError
  );
});
it('reports a message as sent if the wallet locks after it was submitted', async () => {
  await setup();
  submit.mockImplementationOnce((blob: Uint8Array) => {
    AppLockSignal.setUnlocked(false);
    return publish(blob);
  });
  expect(await send()).toEqual({
    txId: chain.at(-1)!.id,
    confirmed: true,
    fee: 1000n,
  });
});
it('finds a join on the next sync if the wallet locked after it was submitted', async () => {
  await setup(3, false);
  submit.mockImplementationOnce((blob: Uint8Array) => {
    AppLockSignal.setUnlocked(false);
    return publish(blob);
  });
  expect(await join()).toMatchObject({ confirmed: false });
  expect((await readAccountGroups(own)).groups[group].state).toBe('invited');
  AppLockSignal.setUnlocked(true);
  await GroupService.syncAccount(ownRing, known);
  expect((await readAccountGroups(own)).groups[group]).toMatchObject({
    state: 'joined',
    joinedAt: { round: 31, intra: 7 },
  });
});
it('starts push for a join found after a lock, replacing a membership set read earlier', async () => {
  await setup(3, false);
  submit.mockImplementationOnce((blob: Uint8Array) => {
    AppLockSignal.setUnlocked(false);
    return publish(blob);
  });
  expect(await join()).toMatchObject({ confirmed: false });
  AppLockSignal.setUnlocked(true);
  updateMembership(group, [a.addr, c.addr]);
  await GroupService.syncAccount(ownRing, known);
  expect((await readAccountGroups(own)).groups[group].member).toBe(true);
  expect((await readJoinedGroups([own], true))?.get(own)).toEqual([
    { address: group, muted: false },
  ]);
});
it('holds each key once when a sync and a send read together', async () => {
  await setup();
  chain.push(update(create, 13).txn());
  const ring = await messaging.getKeyRing(own);
  const both = deferred();
  let searches = 0;
  const read = search.getMockImplementation()!;
  search.mockImplementation(async (q) => {
    if (q.prefix.endsWith('AgAA')) {
      if (++searches === 2) both.resolve();
      await both.promise;
    }
    return read(q);
  });
  await Promise.all([GroupService.syncGroup(ring, group), send()]);
  const ids = groupSession(ring)
    .get(group)!
    .keys.map((k) => k.note.txId);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
});
it.each(['checking', 'building', 'between sends'])(
  'stops on lock while %s',
  async (when) => {
    await setup();
    signers.set(c.addr, outsider.addr);
    if (when === 'checking') {
      const read = search.getMockImplementation()!;
      search.mockImplementation((q) => {
        if (q.address === c.addr) AppLockSignal.setUnlocked(false);
        return read(q);
      });
    } else if (when === 'building') {
      const build = TransactionService.buildTransaction;
      jest
        .spyOn(TransactionService, 'buildTransaction')
        .mockImplementation(async (p) => {
          const result = await build(p);
          AppLockSignal.setUnlocked(false);
          return result;
        });
    } else
      submit.mockImplementationOnce((blob: Uint8Array) => {
        AppLockSignal.setUnlocked(false);
        return publish(blob);
      });
    await refused(() => send(2000n), when === 'between sends' ? 1 : 0);
  }
);
it.each([8, 16])(
  'signs a %i-member update and message at both fee floors',
  async (size) => {
    await setup(size);
    signers.set(own, falcon.address);
    const next = deriveChatKey(entropy, 'falcon1024', own);
    for (const note of [
      createKeyRegistrationNote(next.publicKey),
      v3(next.pk, falcon.address, 'falcon1024'),
    ]) {
      const tx = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: own,
        receiver: own,
        amount: 0n,
        note: new TextEncoder().encode(note),
        suggestedParams: { ...params, flatFee: true, fee: 3000n },
      });
      chain.push(
        decodePayment(indexedPayment(await signWithEntropy(entropy, tx), 30))
      );
    }
    const price = size === 8 ? 3006n : 3091n;
    expect(await prepare()).toEqual({
      total: price + 3000n,
      needsUpdate: true,
      leftOut: [],
    });
    await send(price + 3000n);
    expect(signed().txn.fee).toBe(price);
    expect(signed(1).txn.fee).toBe(3000n);
    for (const tx of chain.slice(-2)) {
      expect(tx.signature?.pqsig).toBeDefined();
      expect(await proofs.checkPaymentSignature(tx, falcon.address)).toBe(
        'valid'
      );
    }
    updated(0, next);
  }
);
it.each([8, 16])(
  'charges only the %i-member update for note size and isolates the transaction cache',
  async (size) => {
    await setup(size);
    signers.set(c.addr, outsider.addr);
    const price = size === 8 ? 1006n : 1091n;
    await send(price + 1000n);
    expect(signed().txn.fee).toBe(price);
    expect(signed(1).txn.fee).toBe(1000n);
    const request = { from: own, to: group, amount: 0, note: 'é'.repeat(964) };
    for (const flag of [undefined, true, undefined] as const) {
      const built = await TransactionService.buildTransaction({
        ...request,
        payForNoteSize: flag,
      });
      if (!('txn' in built)) throw Error('Unexpected group');
      expect(built.txn.fee).toBe(flag ? 1091n : 1000n);
    }
  }
);
it('joins with a proven change, preserving concurrent account edits and the exact accept position', async () => {
  await setup(16, false);
  const peak = measureConcurrency();
  signers.set(c.addr, outsider.addr);
  chain.push(payment('', c.addr, c.addr, c, 21, 0, outsider.addr));
  submit.mockImplementationOnce(async (blob: Uint8Array) => {
    await updateAccountGroups(own, (d) => {
      d.groups[group].muted = true;
    });
    return publish(blob);
  });
  await join();
  expect(peak()).toBe(8);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(open(fieldsAt(), group, own, key, create.listHash)).toEqual({
    type: 4,
  });
  expect(signed().txn.fee).toBe(1000n);
  expect(await proofs.checkPaymentSignature(chain.at(-1)!, own)).toBe('valid');
  const pos = { round: 31, intra: 7 };
  expect((await readAccountGroups(own)).groups[group]).toMatchObject({
    state: 'joined',
    joinedAt: pos,
    readTo: pos,
    muted: true,
  });
});
it.each([a, b, c])(
  'runs the list check again at join after a signer changes for $addr',
  async (owner) => {
    await setup(3, false);
    expect(
      await checkListForJoin(create, own, {
        readAuth: auth,
        readRecords: async () => ({ v1: [], v3: [] }),
        readRekeys: async () => [],
      })
    ).toMatchObject({ kind: 'allowed' });
    signers.set(owner.addr, owner === b ? falcon.address : outsider.addr);
    if (owner === c)
      chain.splice(
        chain.findIndex(
          (t) =>
            t.sender === c.addr &&
            noteText(t).startsWith(KEY_REGISTRATION_PREFIX_V3)
        ),
        1
      );
    await refused(() => join());
  }
);
it('rejects a join above the shown fee before signing', async () => {
  await setup(3, false);
  const error = await refused(() => join(999n));
  expect(error).toBeInstanceOf(MessageFeeChangedError);
  expect(error).toMatchObject({ fee: 1000n });
});
it('needs a verified accept from the indexer to mark the account joined', async () => {
  await setup(3, false);
  submit.mockImplementationOnce((blob: Uint8Array) => {
    const result = publish(blob);
    chain.at(-1)!.signature!.sig![0] ^= 1;
    return result;
  });
  expect(await join()).toMatchObject({ confirmed: false });
  expect(sign).toHaveBeenCalledTimes(1);
  expect((await readAccountGroups(own)).groups[group].state).toBe('invited');
});
it('does not mark a pending join as joined', async () => {
  await setup(3, false);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
    confirmed: false,
  }));
  expect(await join()).toMatchObject({ confirmed: false });
  expect((await readAccountGroups(own)).groups[group].state).toBe('invited');
});
describe.each(['join', 'message', 'update'])('%s payment', (action) => {
  const other = algosdk.decodeAddress(outsider.addr);
  const extra = bytes(32);
  beforeEach(async () => {
    await setup(3, action !== 'join');
    if (action === 'update') signers.set(c.addr, outsider.addr);
  });
  const run = () =>
    action === 'join' ? join() : send(action === 'update' ? 2000n : 1000n);
  it('refuses parameters for another network before signing', async () => {
    suggested.mockResolvedValue({ ...params, genesisHash: extra });
    expect((await refused(run)).message).toMatch(/Nothing was sent/);
  });
  it.each<[string, (tx: any) => void]>([
    ['sender', (t) => (t.sender = other)],
    ['receiver', (t) => (t.payment.receiver = other)],
    ['amount', (t) => (t.payment.amount = 1n)],
    ['close-out', (t) => (t.payment.closeRemainderTo = other)],
    ['rekey', (t) => (t.rekeyTo = other)],
    ['lease', (t) => (t.lease = extra)],
    ['group', (t) => (t.group = extra)],
    ['type', (t) => (t.type = 'keyreg')],
    ['no note', (t) => (t.note = new Uint8Array())],
    ['changed byte', (t) => (t.note[40] ^= 1)],
    ['longer note', (t) => (t.note = Buffer.concat([t.note, extra]))],
    ['missing genesis', (t) => (t.genesisHash = undefined)],

    [
      'amount and higher fee',
      (t) => {
        t.payment.amount = 1n;
        t.fee = 5000n;
      },
    ],
    ['second transaction', () => {}],
  ])('rejects %s without a signature', async (reason, change) => {
    const build = TransactionService.buildTransaction;
    let type: number | undefined;
    jest
      .spyOn(TransactionService, 'buildTransaction')
      .mockImplementation(async (p) => {
        const result = await build(p);
        const fields = decodeNote(p.note);
        if (!('txn' in result) || !fields || fields === 'unknown')
          throw Error('Invalid fixture');
        type = fields.type;
        const { txn, txnBytes } = result;
        if (reason === 'second transaction')
          return { transactions: [txn, txn], txnBytes: [txnBytes, txnBytes] };
        change(txn);
        return result;
      });
    const error = await refused(run);
    if (type === undefined) throw error;
    expect(type).toBe(action === 'join' ? 4 : action === 'message' ? 5 : 2);
    expect(error.message).toMatch(/Nothing was sent/);
    expect(error).not.toBeInstanceOf(MessageFeeChangedError);
  });
});

it('sends under the member update even when the group search overflows', async () => {
  await setup(16);
  const next = update(create);
  chain.push(next.txn());
  const read = search.getMockImplementation()!;
  const junk = payment('voi-grp:v1:AgAA', group, outsider.addr, outsider);
  let active = 0,
    peak = 0;
  search.mockImplementation(async (q) => {
    if (!q.prefix.endsWith('AgAA')) return read(q);
    if (q.role === 'receiver')
      return {
        transactions: [junk],
        nextToken: String(Number(q.next ?? 0) + 1),
      };
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return read(q);
  });
  await send();
  expect(peak).toBe(8);
  expectMessage(next.next);
});

it('leaves out a member with a low-order registration', async () => {
  await setup();
  const publicKey = bytes(0);
  publicKey[0] = 1;
  register(c, c, 23, {
    ...derive(c),
    publicKey,
    pk: algosdk.bytesToBase64(publicKey),
  });
  await send(2000n);
  expect(updated().keys[2]).toEqual(bytes(0));
});

it('signs only one join while the first call is running', async () => {
  await setup(3, false);
  const entered = deferred(),
    release = deferred();
  submit.mockImplementationOnce(async (blob: Uint8Array) => {
    entered.resolve();
    await release.promise;
    return publish(blob);
  });
  const first = join();
  await Promise.race([entered.promise, first]);
  try {
    await expect(join()).rejects.toMatchObject({
      name: 'GroupJoinPendingError',
    });
    expect(sign).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
    await first;
  }
});

it.each(['seen', 'expired', 'timeout'])(
  'holds a submitted join until resolved (%s)',
  async (end) => {
    await setup(3, false);
    submit.mockImplementationOnce((blob: Uint8Array) => {
      if (end === 'timeout') throw Error('timeout');
      return {
        txId: algosdk.decodeSignedTransaction(blob).txn.txID(),
        confirmed: false,
      };
    });
    if (end === 'timeout') await refused(() => join(), 1);
    else expect(await join()).toMatchObject({ confirmed: false });
    round = 130;
    await expect(join()).rejects.toMatchObject({
      name: 'GroupJoinPendingError',
    });
    expect(sign).toHaveBeenCalledTimes(1);
    if (end === 'seen') {
      round = 31;
      publish(submit.mock.calls[0][0]);
      await GroupService.syncAccount(ownRing, known);
      expect((await readAccountGroups(own)).groups[group].state).toBe('joined');
      expect((await refused(() => join(), 1)).name).not.toBe(
        'GroupJoinPendingError'
      );
    } else {
      round++;
      suggested.mockResolvedValue({
        ...params,
        firstValid: 131n,
        lastValid: 231n,
      });
      expect(await join()).toMatchObject({ confirmed: true });
      expect(sign).toHaveBeenCalledTimes(2);
    }
  }
);

it('recognizes an indexed join on retry without signing again', async () => {
  await setup(3, false);
  submit.mockImplementationOnce((blob: Uint8Array) => ({
    ...publish(blob),
    confirmed: false,
  }));
  const first = await join();
  expect(first.confirmed).toBe(false);
  expect(await join()).toMatchObject({ confirmed: true, txId: first.txId });
  expect(sign).toHaveBeenCalledTimes(1);
  expect((await readAccountGroups(own)).groups[group].state).toBe('joined');
});

it('blocks another pending join when the signer read fails', async () => {
  await setup(3, false);
  submit.mockRejectedValueOnce(Error('timeout'));
  await refused(() => join(), 1);
  rekey.mockResolvedValue({ unavailable: true });
  await expect(join()).rejects.toMatchObject({ name: 'GroupJoinPendingError' });
  expect(sign).toHaveBeenCalledTimes(1);
});

it('allows another join after a definitive refusal', async () => {
  await setup(3, false);
  submit.mockRejectedValueOnce(new TransactionRejectedError('', 'overspend'));
  await refused(() => join(), 1);
  expect(await join()).toMatchObject({ confirmed: true });
});

it('sends without a rekeyed member whose new registration signature is refused', async () => {
  await setup();
  const proof = register(c, outsider, 25);
  proof.signature!.sig![0] ^= 1;
  await send(2000n);
  expect(updated().keys[2]).toEqual(bytes(0));
  expect(submit).toHaveBeenCalledTimes(2);
});

it.each(['current', 'out-of-date', 'unchecked'] as const)(
  'quotes exclusions from the checked %s registration before and after an update',
  async (kind) => {
    await setup();
    if (kind === 'current') register(c, outsider, 25);
    else {
      signers.set(c.addr, outsider.addr);
      if (kind === 'unchecked') inventMultisig(outsider.addr);
    }
    const leftOut = kind === 'current' ? [] : [c.addr];
    const before = await checkSend(own, group, 0);
    expect(before.states[2].kind).toBe(kind);
    expect(before.quote).toEqual({ total: 2000n, needsUpdate: true, leftOut });
    await send(2000n);
    expect((await checkSend(own, group, 0)).quote).toEqual({
      total: 1000n,
      needsUpdate: false,
      leftOut,
    });
  }
);

function confirmChange(next: GroupList) {
  chain.push(
    proposal(next, create.list, 26, key, group),
    groupRekey(create.list, next, 29, group)
  );
  signers.set(group, addressOf(next));
}

function addAccounts(...accounts: TestAccount[]) {
  for (const account of accounts) register(account);
  const next = {
    ...create.list,
    members: [
      ...create.list.members,
      ...accounts.map((x) => ({
        account: x.addr,
        signer: x.addr,
        chatKey: derive(x).publicKey,
      })),
    ],
  };
  confirmChange(next);
  return next;
}

it('refuses to sign or submit a message when a signer mismatch makes the group read-only', async () => {
  await setup();
  signers.set(group, outsider.addr);
  expect((await refused(send)).message).toBe('Group unavailable');
  expect(openGroupSession(own, group)?.historyStatus).toBe('readOnly');
});

it('refuses to sign or submit a message after a confirmed change removes the sender', async () => {
  await setup();
  confirmChange({
    ...create.list,
    members: create.list.members.filter((m) => m.account !== own),
  });
  expect((await refused(send)).message).toBe('Group unavailable');
  expect(openGroupSession(own, group)?.membership).toBe('removed');
});

it('joins an added account under the new list key and shows its accept to an existing member', async () => {
  await setup();
  const added = makeAccount('added');
  const next = addAccounts(added);
  await sendGroupInvites(own, group, 2000n);
  const members = fieldsAt();
  if (members.type !== 11) throw Error('Expected a members note');
  const secret = unwrap(
    derive(added).secretKey,
    members.epk,
    members.commit,
    members.wraps
  );
  if (!secret) throw Error('Missing wrap for the added account');
  expect(signed(1).txn.payment?.receiver.toString()).toBe(added.addr);
  expect(decodeNote(noteText(chain.at(-1)!))).toEqual({ type: 3, group });

  const wallet = JSON.parse(disk.get('voi_wallet_metadata')!);
  wallet.accounts.push({
    id: 'added',
    address: added.addr,
    type: AccountType.STANDARD,
    backupVerified: true,
  });
  disk.set('voi_wallet_metadata', JSON.stringify(wallet));
  AccountSecureStorage['privateKeyCache'].set('added-biometric', {
    key: added.sk.slice(),
    timestamp: Date.now(),
  });
  const ring = await messaging.getKeyRing(added.addr);
  const discovery = await GroupService.discover(ring, {
    known: new Set([own]),
  });
  expect(discovery.account.groups[group].state).toBe('invited');
  sign.mockClear();
  submit.mockClear();
  const result = await GroupService.joinGroup(added.addr, group, 1000n);
  expect(sign).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(1);
  const accept = chain.at(-1)!;
  expect(accept.sender).toBe(added.addr);
  expect(accept.paymentTransaction?.receiver).toBe(group);
  expect(await proofs.checkPaymentSignature(accept, added.addr)).toBe('valid');
  expect(fieldsAt().type).toBe(4);
  rows.push(row(accept, 1));
  const live = await GroupService.syncGroup(ownRing, group);
  expect(live.accepts).toContainEqual(
    expect.objectContaining({ sender: added.addr, txId: accept.id })
  );
  expect(
    open(fieldsAt(), group, added.addr, secret, hash(next, group))
  ).toEqual({
    type: 4,
  });
  expect(result.confirmed).toBe(true);
});

it('wraps a key update for every member after an addition and rejects the old wrap count', async () => {
  await setup();
  const added = makeAccount('added');
  const next = addAccounts(added);
  await sendGroupInvites(own, group, 2000n);
  const live = openGroupSession(own, group)!;
  const binding = live.lists.current!;
  expect(fieldsAt().type).toBe(11);
  expect(live.lists.keysFor(live.keys)[0]).toMatchObject({
    kind: 'opened',
    note: { txId: signed().txn.txID() },
  });

  register(c, outsider, ++round);
  await send(2000n);
  const fields = fieldsAt(2);
  if (fields.type !== 2) throw Error('Expected a key update');
  expect(fields.wraps).toHaveLength(next.members.length);
  const listHash = hash(next, group);
  const keys = [derive(a), derive(b), derive(c, outsider), derive(added)];
  const updateId = signed(2).txn.txID();
  const tx = chain.find((t) => t.id === updateId)!;
  for (const [i, member] of next.members.entries()) {
    const secret = unwrap(
      keys[i].secretKey,
      fields.epk,
      fields.commit,
      fields.wraps[i]
    );
    if (!secret) throw Error('Missing member wrap');
    expect(open(fields, group, own, secret, listHash)).toEqual({
      type: 2,
      listId: listHash.slice(0, 16),
      keys: keys.map((k) => k.publicKey),
    });
    const ring = {
      ...ownRing,
      accountAddress: member.account,
      current: keys[i],
    };
    const accepted = await acceptKeyUpdate(tx, binding, ring, auth);
    expect(accepted.kind).toBe('opened');
  }

  // Keep the new context and list ID so that only the wrap count is stale.
  const old = update(live.create);
  old.fields.sealed = seal(
    {
      type: 2,
      listHash,
      listId: listHash.slice(0, 16),
      keys: live.create.keys,
    },
    group,
    a.addr,
    old.next,
    nonce
  );
  const stale = payment(encodeNote(old.fields), group, a.addr, a, ++round);
  expect(await acceptKeyUpdate(stale, binding, ownRing, auth)).toEqual({
    kind: 'rejected',
    reason: 'count',
  });
});

it.each([true, false])(
  'confirms the new key before inviting added accounts with a following message %s',
  async (withMessage) => {
    await setup();
    const extra = makeAccount('added');
    addAccounts(extra, outsider);
    const started = deferred(),
      release = deferred();
    submit.mockImplementationOnce(async (blob: Uint8Array) => {
      started.resolve();
      await release.promise;
      return publish(blob);
    });
    const job = withMessage ? send(6000n) : sendGroupInvites(own, group, 6000n);
    await Promise.race([started.promise, job]);
    const second = withMessage ? send(6000n, 'Second message') : undefined;
    try {
      await Promise.resolve();
      expect(fieldsAt().type).toBe(11);
      expect(submit).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
    }
    await Promise.all([job, second]);
    expect(submit).toHaveBeenCalledTimes(withMessage ? 5 : 3);
    for (const [i, who] of [extra, outsider].entries()) {
      const txn = signed(i + 1).txn;
      expect(txn.group).toBeUndefined();
      expect(txn.payment?.receiver.toString()).toBe(who.addr);
      expect(decodeNote(new TextDecoder().decode(txn.note))).toEqual({
        type: 3,
        group,
      });
    }
    if (withMessage) {
      expect(fieldsAt(3).type).toBe(5);
      expect(fieldsAt(4).type).toBe(5);
    }
  }
);
