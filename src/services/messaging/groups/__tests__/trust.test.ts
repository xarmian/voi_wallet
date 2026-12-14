import algosdk from 'algosdk';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import nacl from 'tweetnacl';
import { encodeBase64 } from 'tweetnacl-util';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { decodePayment, signedPayment } from '../../__tests__/signedPayment';
import {
  KEY_REGISTRATION_PREFIX_V3,
  readChatKeyRecords,
} from '../../chatKeyRecords';
import { groupAddress } from '../address';
import { encodeNote } from '../codec';
import { context, seal, wrap } from '../groupKeys';
import { keyToSendUnder, sealMessage } from '../sendKey';
import {
  acceptCreate,
  acceptKeyUpdate,
  acceptNote,
  checkListForJoin,
  newestKey,
} from '../trust';
import type { GroupNote, GroupList } from '../types';
import {
  a,
  b,
  c,
  auth,
  authMap,
  bytes,
  chat,
  created,
  creation,
  ephemeral,
  key,
  list,
  member,
  nonce,
  outsider,
  payment,
  ring,
  update,
} from './fixtures';

const mockRecords = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getIndexerClient: () => ({
        searchForTransactions: () => ({
          address: jest.fn().mockReturnThis(),
          addressRole: jest.fn().mockReturnThis(),
          notePrefix: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          do: mockRecords,
        }),
      }),
    }),
  },
}));

const rejected = (reason: string) => ({ kind: 'rejected', reason });
type Create = Awaited<ReturnType<typeof created>>;
const [alice, bob, carol] = list.members;
const options = ({ candidate, invite }: ReturnType<typeof creation>) => ({
  candidates: [candidate()],
  invite,
  ring,
});
const roster = (members = list.members, threshold = 2): GroupList => ({
  ...list,
  members,
  threshold,
});
const row = (create: Create, note: string, sender = a.addr): GroupNote => ({
  note,
  sender,
  receiver: create.note.receiver,
  txId: 'row',
  round: 23,
  intra: 0,
  time: 0,
});

describe('creation', () => {
  it('requires an invite unless this account created it', async () => {
    const { candidates } = options(creation());
    expect(await acceptCreate({ candidates, ring })).toMatchObject(
      rejected('invite')
    );
    expect(
      (
        await acceptCreate({
          candidates,
          ring: { ...ring, accountAddress: a.addr, current: chat(3) },
        })
      ).kind
    ).toBe('opened');
  });
  it.each(['round', 'sender', 'receiver', 'group'] as const)(
    'requires matching invite %s',
    async (field) => {
      const info = creation();
      const invite = payment(
        encodeNote({ type: 3, group: field === 'group' ? c.addr : info.group }),
        field === 'receiver' ? c.addr : b.addr,
        field === 'sender' ? c.addr : a.addr,
        field === 'sender' ? c : a,
        field === 'round' ? 21 : 20
      );
      expect(await acceptCreate({ ...options(info), invite })).toMatchObject(
        rejected('invite')
      );
    }
  );
  it('requires an opening with one of our chat keys', async () => {
    const test = options(creation());
    const other = { ...ring, current: chat(18) };
    expect(await acceptCreate({ ...test, ring: other })).toMatchObject(
      rejected('wrap')
    );
    expect(
      (
        await acceptCreate({
          ...test,
          ring: { ...other, previous: [ring.current] },
        })
      ).kind
    ).toBe('opened');
  });
  it.each(['revoked', 'incomplete'] as const)(
    'refuses a %s ring',
    async (reason) => {
      expect(
        await acceptCreate({
          ...options(creation()),
          ring: {
            ...ring,
            revoked: reason === 'revoked',
            complete: reason !== 'incomplete',
          },
        })
      ).toMatchObject(rejected('ring'));
    }
  );
  it('checks the commitment after a wrap opens', async () => {
    const info = creation();
    const wrong = bytes(51);
    info.fields.commit = wrong;
    info.fields.wraps = list.members.map((m) =>
      wrap(ephemeral, m.chatKey, wrong, key)
    );
    expect(await acceptCreate(options(info))).toMatchObject(rejected('commit'));
  });
  it('checks the create context', async () => {
    const info = creation();
    info.fields.sealed = seal(
      { type: 1, list },
      info.group,
      c.addr,
      key,
      nonce
    );
    expect(await acceptCreate(options(info))).toMatchObject(
      rejected('context')
    );
  });
  it.each([0, 4])('refuses threshold %i', async (threshold) => {
    const info = creation(roster(list.members, threshold), creation().group);
    expect(await acceptCreate(options(info))).toMatchObject(
      rejected('threshold')
    );
  });
  it.each([1, 17])(
    'refuses a count of %i even with a full envelope',
    async (n) => {
      const members = Array.from(
        { length: n },
        (_, i) => list.members[i] ?? member(makeAccount(i), i + 10)
      );
      const group = groupAddress(
        1,
        members.map((m) => m.signer)
      );
      const info = creation(roster(members, 1), group);
      const { commit, epk, wraps, sealed } = info.fields;
      const note =
        'voi-grp:v1:' +
        encodeBase64(
          concatBytes(
            Uint8Array.of(1, 0, 0),
            commit,
            epk,
            Uint8Array.of(n),
            ...wraps,
            sealed
          )
        );
      expect(
        await acceptCreate({
          ring: { ...ring, accountAddress: a.addr, current: chat(3) },
          candidates: [payment(note, group)],
        })
      ).toMatchObject(rejected('shape'));
    }
  );
  it.each([
    ['duplicate-account', { ...carol, account: b.addr }],
    ['duplicate-signer', { ...carol, signer: b.addr }],
    ['weak-signer', { ...carol, signer: algosdk.encodeAddress(bytes(0)) }],
    ['not-listed', { ...bob, account: outsider.addr }],
  ] as const)('refuses %s', async (reason, changed) => {
    const members =
      reason === 'not-listed' ? [alice, changed, carol] : [alice, bob, changed];
    expect(
      await acceptCreate(options(creation(roster(members))))
    ).toMatchObject(rejected(reason));
  });
  it.each([0, 1])(
    'refuses a small-order chat key starting with %i',
    async (first) => {
      const info = creation();
      const chatKey = bytes(0);
      chatKey[0] = first;
      const members = [alice, bob, { ...carol, chatKey }];
      info.fields.sealed = seal(
        { type: 1, list: roster(members) },
        info.group,
        a.addr,
        key,
        nonce
      );
      expect(await acceptCreate(options(info))).toMatchObject(
        rejected('weak-chat-key')
      );
    }
  );
  it('requires the exact order at the group address', async () => {
    const info = creation(list, groupAddress(2, [b.addr, a.addr, c.addr]));
    expect(await acceptCreate(options(info))).toMatchObject(
      rejected('address')
    );
  });
  it('requires the creator in the list', async () => {
    const info = creation(
      roster([{ ...alice, account: outsider.addr }, bob, carol])
    );
    expect(await acceptCreate(options(info))).toMatchObject(
      rejected('creator')
    );
  });
  it('checks the listed creator signer even when it differs from the account', async () => {
    const info = creation(
      roster([{ ...alice, signer: outsider.addr }, bob, carol])
    );
    expect(await acceptCreate(options(info))).toMatchObject(
      rejected('signature')
    );
    expect(
      await acceptCreate({
        ...options(info),
        candidates: [info.candidate(outsider)],
      })
    ).toMatchObject({ kind: 'opened', note: { signer: outsider.addr } });
  });
  it('takes the lowest passing position and keeps the first accepted list', async () => {
    const info = creation();
    const test = {
      ...options(info),
      candidates: [
        info.candidate(a, 5),
        info.candidate(outsider, 0),
        info.candidate(a, 3),
      ],
    };
    const first = await acceptCreate(test);
    expect(first).toMatchObject({ kind: 'opened', note: { intra: 3 } });
    if (first.kind === 'opened')
      expect(
        await acceptCreate({ ...test, existing: first.note })
      ).toMatchObject(rejected('already-created'));
  });
});

async function acceptedUpdate(
  create: Create,
  seed = 11,
  intra = 1,
  readAuth = auth
) {
  const result = await acceptKeyUpdate(
    update(create, seed).txn(a, intra),
    create,
    ring,
    readAuth
  );
  if (result.kind !== 'opened') throw Error('Expected an open update');
  return result;
}
it('takes the earlier round first', async () => {
  const { group, fields } = creation();
  const own = { ...ring, accountAddress: a.addr, current: chat(3) };
  const at = (round: number, intra: number) =>
    payment(encodeNote(fields), group, a.addr, a, round, intra);
  expect(
    await acceptCreate({ candidates: [at(22, 1), at(21, 5)], ring: own })
  ).toMatchObject({ kind: 'opened', note: { round: 21, intra: 5 } });
});

describe('key updates', () => {
  it('refuses an outsider signature on exactly the same update sealed to all members and never sends under it', async () => {
    const create = await created();
    const { txn } = update(create);
    const forged = txn(outsider);
    expect(forged.id).toBe(txn().id);
    const result = await acceptKeyUpdate(forged, create, ring, auth);
    expect(result).toMatchObject(rejected('signature'));
    const good = await acceptKeyUpdate(txn(), create, ring, auth);
    expect(good).toMatchObject({ kind: 'opened', note: { signer: a.addr } });
    const latest = newestKey([
      create,
      ...(result.kind === 'rejected' ? [] : [result]),
    ]);
    expect(latest).toBe(create);
    if (latest.kind !== 'opened') throw Error('Expected the create key');
    const message = sealMessage(
      keyToSendUnder(latest, authMap)!,
      b.addr,
      'hello',
      nonce
    );
    expect(
      await acceptNote(
        row(create, message, b.addr),
        create,
        [create],
        b.addr,
        auth
      )
    ).toMatchObject({ kind: 'message', text: 'hello' });
    if (good.kind === 'opened')
      expect(keyToSendUnder(good, authMap)).not.toBeNull();
  });
  it('allows a new signer only while the node still names it', async () => {
    const create = await created();
    const txn = update(create).txn(outsider);
    expect(
      await acceptKeyUpdate(txn, create, ring, async () => outsider.addr)
    ).toMatchObject({ kind: 'opened', note: { signer: outsider.addr } });
    expect(
      await acceptKeyUpdate(txn, create, ring, async () => c.addr)
    ).toMatchObject(rejected('signature'));
  });
  it('keeps an update that seals a wrong key to this account as closed', async () => {
    const create = await created();
    const { fields, txn } = update(create);
    const mine = list.members.findIndex((m) => m.account === b.addr);
    const good = fields.wraps[mine];
    fields.wraps[mine] = wrap(
      bytes(51),
      list.members[mine].chatKey,
      fields.commit,
      bytes(19)
    );
    expect(await acceptKeyUpdate(txn(), create, ring, auth)).toMatchObject({
      kind: 'closed',
      note: { signer: a.addr },
    });
    fields.wraps[mine] = good;
    expect(await acceptKeyUpdate(txn(), create, ring, auth)).toMatchObject({
      kind: 'opened',
    });
  });
  it.each(['count', 'context', 'list-id', 'non-member'] as const)(
    'rejects a wrong %s',
    async (reason) => {
      const create = await created();
      const { fields, next } = update(create);
      const group = create.note.receiver;
      if (reason === 'count') {
        fields.wraps.pop();
      }
      fields.sealed = seal(
        {
          type: 2,
          listHash: create.listHash,
          listId:
            reason === 'list-id' ? bytes(35, 16) : create.listHash.slice(0, 16),
          keys: list.members
            .slice(0, fields.wraps.length)
            .map((m) => m.chatKey),
        },
        group,
        reason === 'context' ? c.addr : a.addr,
        next,
        nonce
      );
      const txn =
        reason === 'non-member'
          ? payment(encodeNote(fields), group, outsider.addr, outsider)
          : payment(encodeNote(fields), group);
      expect(await acceptKeyUpdate(txn, create, ring, auth)).toMatchObject(
        rejected(reason)
      );
    }
  );
  it('opens simultaneous updates and sends under the higher position', async () => {
    const create = await created();
    const earlier = await acceptedUpdate(create, 12, 4),
      later = await acceptedUpdate(create, 13, 5);
    const keys = [later, earlier, create];
    expect(newestKey(keys)).toBe(later);
    for (const k of [earlier, later]) {
      const text = String(k.note.intra);
      const message = sealMessage(
        keyToSendUnder(k, authMap)!,
        a.addr,
        text,
        nonce
      );
      expect(
        await acceptNote(row(create, message), create, keys, b.addr, auth)
      ).toMatchObject({ kind: 'message', text });
    }
  });
  it.each(['create', 'update'])(
    'reads a %s from a former signer but requires current auth to send',
    async (type) => {
      const create = await created();
      const current =
        type === 'create'
          ? create
          : await acceptedUpdate(create, 11, 1, async () => outsider.addr);
      const send = keyToSendUnder(current, authMap);
      expect(send).not.toBeNull();
      const message = sealMessage(send!, a.addr, 'history', nonce);
      const changed = new Map(authMap).set(a.addr, outsider.addr);
      expect(keyToSendUnder(current, changed)).toBeNull();
      expect(keyToSendUnder(current, new Map())).toBeNull();
      expect(
        await acceptNote(
          row(create, message),
          create,
          [current],
          b.addr,
          async () => outsider.addr
        )
      ).toMatchObject({ kind: 'message', text: 'history' });
    }
  );
  it('requires an indexer signature even if a row has the same id and bytes', async () => {
    const create = await created();
    const { txn, fields } = update(create);
    const unsigned = txn();
    unsigned.signature = undefined;
    const raw = {
      ...row(create, encodeNote(fields)),
      txId: unsigned.id!,
      round: 21,
      intra: 1,
    };
    expect(await acceptNote(raw, create, [create], b.addr, auth)).toMatchObject(
      rejected('key-note')
    );
    expect(await acceptKeyUpdate(unsigned, create, ring, auth)).toMatchObject(
      rejected('unsupported')
    );
    expect(await acceptKeyUpdate(txn(), create, ring, auth)).toMatchObject({
      kind: 'opened',
      note: { signer: a.addr },
    });
  });
});

describe('messages and accepts', () => {
  it('binds a message to sender and group and skips duplicates', async () => {
    const create = await created();
    const note = sealMessage(
      keyToSendUnder(create, authMap)!,
      a.addr,
      'hello',
      nonce
    );
    const read = (data: GroupNote, seen?: Set<string>) =>
      acceptNote(data, create, [create], b.addr, auth, seen);
    expect(await read(row(create, note))).toMatchObject({
      kind: 'message',
      text: 'hello',
    });
    const copy = await read(row(create, note, c.addr));
    expect(copy).toMatchObject(rejected('message-context'));
    expect(copy).not.toHaveProperty('text');
    const decrypt = jest.spyOn(nacl.secretbox, 'open');
    try {
      expect(await read(row(create, note, outsider.addr))).toMatchObject(
        rejected('non-member')
      );
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      decrypt.mockRestore();
    }
    expect(
      await read({ ...row(create, note), receiver: c.addr })
    ).toMatchObject(rejected('shape'));
    const other = await created(roster(list.members, 1));
    expect(
      await acceptNote(row(other, note), other, [other], b.addr, auth)
    ).toMatchObject(rejected('unknown-key'));
    expect(await read(row(create, note), new Set(['row']))).toMatchObject(
      rejected('duplicate')
    );
  });
  it('drops an authenticated message with a truncated reply', async () => {
    const create = await created();
    const plain = concatBytes(
      context(5, create.note.receiver, a.addr, create.commit, create.listHash),
      Uint8Array.of(1)
    );
    const note = encodeNote({
      type: 5,
      keyId: create.keyId,
      sealed: concatBytes(nonce, nacl.secretbox(plain, nonce, key)),
    });
    expect(
      await acceptNote(row(create, note), create, [create], b.addr, auth)
    ).toMatchObject(rejected('context'));
  });
  it('skips reply bytes and ignores future flags', async () => {
    const create = await created();
    const plain = concatBytes(
      context(5, create.note.receiver, a.addr, create.commit, create.listHash),
      Uint8Array.of(129),
      bytes(77),
      utf8ToBytes('reply')
    );
    const note = encodeNote({
      type: 5,
      keyId: create.keyId,
      sealed: concatBytes(nonce, nacl.secretbox(plain, nonce, key)),
    });
    expect(
      await acceptNote(row(create, note), create, [create], b.addr, auth)
    ).toMatchObject({ kind: 'message', text: 'reply' });
  });
  it.each(['voi-grp:v2:hello', 'voi-grp:v1:BgAA'])(
    'shows %s only from a member',
    async (note) => {
      const create = await created();
      expect(
        await acceptNote(row(create, note), create, [create], b.addr, auth)
      ).toMatchObject({ kind: 'unknown' });
      expect(
        await acceptNote(
          row(create, note, outsider.addr),
          create,
          [create],
          b.addr,
          auth
        )
      ).toMatchObject(rejected('non-member'));
    }
  );
  it('requires proof of our own accept against the listed signer alone', async () => {
    const create = await created();
    const group = create.note.receiver;
    const note = encodeNote({
      type: 4,
      keyId: create.keyId,
      sealed: seal(
        { type: 4, listHash: create.listHash },
        group,
        b.addr,
        key,
        nonce
      ),
    });
    const data = row(create, note, b.addr);
    expect(
      await acceptNote(data, create, [create], b.addr, auth)
    ).toMatchObject(rejected('signature'));
    expect((await acceptNote(data, create, [create], c.addr, auth)).kind).toBe(
      'accept'
    );
    const txn = payment(note, group, b.addr, outsider);
    expect(await acceptNote(txn, create, [create], b.addr, auth)).toMatchObject(
      rejected('signature')
    );
    expect(
      (
        await acceptNote(
          txn,
          create,
          [create],
          b.addr,
          async () => outsider.addr
        )
      ).kind
    ).toBe('rejected');
    expect(
      (
        await acceptNote(
          payment(note, group, b.addr, b),
          create,
          [create],
          b.addr,
          auth
        )
      ).kind
    ).toBe('accept');
  });
  it.each(['amount', 'rekey', 'close', 'lease'] as const)(
    'rejects payment with %s',
    async (field) => {
      const create = await created();
      const txn = payment('voi-grp:v2:hello', create.note.receiver);
      if (field === 'amount') txn.paymentTransaction!.amount = 1n;
      if (field === 'rekey') txn.rekeyTo = c.account.addr;
      if (field === 'close') txn.paymentTransaction!.closeRemainderTo = c.addr;
      if (field === 'lease') txn.lease = bytes(5);
      expect(
        await acceptNote(txn, create, [create], b.addr, auth)
      ).toMatchObject(rejected('shape'));
    }
  );
});

describe('join', () => {
  function registration(signer = c, round = 20, intra = 1, listed = c) {
    const note =
      KEY_REGISTRATION_PREFIX_V3 +
      encodeBase64(
        utf8ToBytes(
          JSON.stringify({ auth: listed.addr, m: 'ed25519', pk: chat(9).pk })
        )
      );
    const raw = signedPayment(c.addr, signer, note, round);
    return decodePayment({
      ...raw,
      'intra-round-offset': intra,
      'auth-addr': listed.addr === c.addr ? undefined : listed.addr,
    });
  }
  const legacy = (seed = 9, round = 10, intra = 0) =>
    payment('voi-msg-key:v1:' + chat(seed).pk, c.addr, c.addr, c, round, intra);
  const rekey = (round: number, intra: number, to = outsider, from = c) =>
    payment('', c.addr, c.addr, from, round, intra, to.addr);
  function check(
    create: Create,
    transactions: algosdk.indexerModels.Transaction[],
    changed = c.addr,
    rekeys = [rekey(21, 0)]
  ) {
    mockRecords.mockResolvedValue({
      transactions: [...transactions, legacy()],
      currentRound: 30n,
    });
    return checkListForJoin(create, b.addr, {
      readAuth: async (address) =>
        address === changed ? outsider.addr : address,
      readRecords: readChatKeyRecords,
      readRekeys: async () => rekeys,
    });
  }
  const allowed = { kind: 'allowed', changed: [c.addr] };
  it('orders rekeys on either side of creation within a round and checks the final signer', async () => {
    const create = await created();
    const records = [registration(c, 12)];
    expect(await check(create, records, c.addr, [rekey(20, 1)])).toMatchObject(
      rejected('unproven')
    );
    expect(await check(create, records, c.addr, [rekey(20, 3)])).toEqual(
      allowed
    );
    for (const incomplete of [[], [rekey(20, 3, a)]]) {
      expect(await check(create, records, c.addr, incomplete)).toMatchObject({
        kind: 'retry',
      });
    }
  });
  it('allows an honest return to the registered key with a legacy registration in between', async () => {
    const create = await created();
    const records = [
      registration(c, 12),
      payment('voi-msg-key:v1:' + chat(15).pk, c.addr, c.addr, outsider, 14),
      legacy(9, 19),
      legacy(11, 20, 3),
    ];
    const changes = [rekey(20, 4), rekey(17, 0, c, outsider), rekey(13, 0)];
    expect(await check(create, records, c.addr, changes)).toEqual(allowed);
    expect(await check(create, records.slice(0, 2), c.addr, changes)).toEqual(
      allowed
    );
  });
  it('follows only the member rekeys through nested transactions in execution order', async () => {
    const create = await created();
    const outer = rekey(18, 0);
    const inner = rekey(18, 1, c, outsider);
    const nested = rekey(18, 2);
    const other = payment('', a.addr, a.addr, a, 18, 4, c.addr);
    inner.innerTxns = [nested];
    outer.innerTxns = [inner, other];
    const prove = () =>
      check(create, [registration(c, 12)], c.addr, [rekey(22, 0), outer]);
    expect(await prove()).toMatchObject(rejected('unproven'));
    outer.innerTxns.splice(1, 0, rekey(18, 3, c, outsider));
    expect(await prove()).toEqual(allowed);
    inner.innerTxns = [];
    outer.innerTxns = [inner];
    expect(await prove()).toEqual(allowed);
  });
  it('retries if a rekey cannot be placed on chain', async () => {
    const change = rekey(21, 0);
    change.intraRoundOffset = undefined;
    expect(
      await check(await created(), [registration()], c.addr, [change])
    ).toMatchObject({ kind: 'retry' });
  });
  it('retries conflicting rekey positions', async () => {
    const create = await created();
    expect(
      await check(create, [registration()], c.addr, [
        rekey(21, 0, a),
        rekey(21, 0),
      ])
    ).toMatchObject({ kind: 'retry' });
  });
  it('tries every matching v3 proof even if a newer one is invalid or unsupported', async () => {
    const create = await created();
    const good = registration(c, 12);
    const bad = registration(outsider, 13);
    const unsupported = registration(c, 14);
    unsupported.signature = undefined;
    expect(await check(create, [unsupported, bad, good])).toEqual(allowed);
    expect(await check(create, [unsupported, bad])).toMatchObject({
      kind: 'retry',
    });
    expect(await check(create, [bad, good])).toEqual(allowed);
    expect(await check(create, [good, legacy(15, 19), bad])).toMatchObject(
      rejected('unproven')
    );
  });
  it('requires a registration from the named account for the exact signer on the list', async () => {
    const create = await created(
      roster([alice, bob, { ...carol, signer: outsider.addr }])
    );
    const checkSigner = (txn: algosdk.indexerModels.Transaction) =>
      check(create, [txn], '', [rekey(15, 0), rekey(21, 0, c, outsider)]);
    expect(await checkSigner(registration())).toMatchObject({
      ...rejected('unproven'),
      account: c.addr,
    });
    expect(
      await checkSigner(registration(outsider, 20, 1, outsider))
    ).toMatchObject(allowed);
  });
  it.each([
    [a.addr, 'creator-changed'],
    [b.addr, 'own-changed'],
  ])('refuses when %s changed', async (address, reason) => {
    const create = await created();
    expect(await check(create, [], address)).toMatchObject(rejected(reason));
    expect(await check(create, [], '')).toMatchObject({
      kind: 'allowed',
      changed: [],
    });
  });
  it.each([
    'missing',
    'later round',
    'same position',
    'later position',
  ] as const)('refuses an unproven signer with %s', async (condition) => {
    const create = await created();
    const records =
      condition === 'missing'
        ? []
        : [
            registration(
              c,
              condition === 'later round' ? 21 : 20,
              condition === 'later position'
                ? 3
                : condition === 'same position'
                  ? 2
                  : 1
            ),
          ];
    expect(await check(create, records)).toMatchObject({
      ...rejected('unproven'),
      account: c.addr,
    });
    expect(await check(create, [registration()])).toMatchObject(allowed);
  });
  it('retries an unproven signer with a wrong signature', async () => {
    const create = await created();
    expect(await check(create, [registration(outsider)])).toEqual({
      kind: 'retry',
      account: c.addr,
    });
    expect(await check(create, [registration()])).toMatchObject(allowed);
  });
  it('retries incomplete reads or an unsupported proof and marks a proven change', async () => {
    const create = await created();
    mockRecords.mockRejectedValueOnce(new Error('offline'));
    expect(await check(create, [registration()])).toMatchObject({
      kind: 'retry',
    });
    expect(await check(create, [registration()])).toMatchObject(allowed);
    const unsupported = registration();
    unsupported.signature = undefined;
    expect(await check(create, [unsupported])).toMatchObject({ kind: 'retry' });
    expect(await check(create, [registration()])).toMatchObject(allowed);
  });
});

it('does not make a SendKey from a raw row or a closed update', async () => {
  const create = await created();
  const { txn, fields } = update(create);
  const closed = await acceptKeyUpdate(
    txn(),
    create,
    { ...ring, current: chat(80) },
    auth
  );
  if (closed.kind !== 'closed') throw Error('Expected closed update');
  // @ts-expect-error A verified signature alone cannot open a key.
  expect(keyToSendUnder(closed, authMap)).toBeNull();
  const unverified = { ...row(create, encodeNote(fields)), signer: a.addr };
  // @ts-expect-error The source cannot supply an accepted key.
  expect(keyToSendUnder(unverified, authMap)).toBeNull();
  const opened = await acceptKeyUpdate(txn(), create, ring, auth);
  if (opened.kind !== 'opened') throw Error('Expected open update');
  expect(keyToSendUnder(opened, authMap)).not.toBeNull();
});

it('opens a message even when an earlier closed update claims the same ID', async () => {
  const create = await created();
  const bad = update(create);
  bad.fields.wraps[1] = bytes(0, 48);
  const closed = await acceptKeyUpdate(bad.txn(), create, ring, auth);
  if (closed.kind !== 'closed') throw Error('Expected a closed key');
  const good = await acceptedUpdate(create, 11, 3);
  const message = sealMessage(
    keyToSendUnder(good, authMap)!,
    a.addr,
    'hello',
    nonce
  );
  expect(
    await acceptNote(
      row(create, message),
      create,
      [create, closed, good],
      b.addr,
      auth
    )
  ).toMatchObject({ kind: 'message', text: 'hello' });
});

it('rejects an off-curve signer even when the group address matches', async () => {
  const invalid = bytes(0);
  invalid[0] = 2;
  expect(algosdk.couldBeCurvePoint(invalid)).toBe(false);
  const signer = algosdk.encodeAddress(invalid);
  const info = creation(roster([alice, bob, { ...carol, signer }]));
  expect(await acceptCreate(options(info))).toMatchObject(
    rejected('weak-signer')
  );
});

it('gives a group with an invisible name a readable default', async () => {
  expect((await created({ ...list, name: ' \u200b\u202e ' })).list.name).toBe(
    'Unnamed group'
  );
});
