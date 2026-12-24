import { chain, disk, readSigner, search } from './reads';
import algosdk from 'algosdk';
import { randomBytes } from 'crypto';
import { makeAccount, type TestAccount } from '@/__tests__/fixtures/algorand';
import { getCrypto } from '@/platform';
import { NetworkService } from '@/services/network';
import {
  NetworkChangedError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';
import { getNetworkConfig } from '@/services/network/config';
import {
  deriveFalcon,
  signWithEntropy,
} from '@/services/secure/falcon/falconKeys';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import {
  assertSignedGroup,
  GROUP_REVIEW_TTL_MS,
  isOneGroup,
} from '@/services/transactions/groupAssembly';
import { registerWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';
import { decodePayment, indexedPayment } from '../../__tests__/signedPayment';
import { KEY_REGISTRATION_PREFIX_V3 } from '../../chatKeyRecords';
import { deriveChatKey } from '../../chatKeys';
import { createKeyRegistrationNote } from '../../keyRegistry';
import { messagingNetworkId } from '../../messagingNetwork';
import { groupAddress } from '../address';
import {
  buildGroupCreation,
  GroupMemberError,
  quoteCreation,
  waitForCreation,
  readMember,
  checkCreator,
} from '../create';
import { acceptCreate } from '../trust';
import { a, b, bytes, c, creation, outsider, pair, payment } from './fixtures';

// Real signatures in JavaScript: over 5 s on a busy machine.
jest.setTimeout(30_000);

jest.mock('@/services/transactions/walletBuiltGroups', () => ({
  registerWalletBuiltGroup: jest.fn(),
}));

const networkId = messagingNetworkId();
const network = getNetworkConfig(networkId);
const params = {
  fee: 0n,
  minFee: 1000n,
  firstValid: 30n,
  lastValid: 1030n,
  genesisID: network.genesisId,
  genesisHash: algosdk.base64ToBytes(network.genesisHash),
};
const suggested = jest.fn();
const signers = new Map<string, string>();
const random: Uint8Array[] = [];
const entropy = bytes(9);
let falcon: ReturnType<typeof deriveFalcon>;
const owners = [
  a,
  b,
  ...Array.from({ length: 15 }, (_, i) => makeAccount('create' + i)),
];
const addresses = owners.map((o) => o.addr);
const request = {
  account: a.addr,
  members: [a.addr, b.addr],
  threshold: 2,
  name: 'é'.repeat(32),
};
const decode = (base64: string) =>
  algosdk.decodeUnsignedTransaction(algosdk.base64ToBytes(base64));
const v3 = (pk: string, auth: string, m = 'ed25519') =>
  KEY_REGISTRATION_PREFIX_V3 +
  Buffer.from(JSON.stringify({ pk, auth, m })).toString('base64');

function register(owner: TestAccount, signer = owner) {
  if (owner !== signer) signers.set(owner.addr, signer.addr);
  const current = deriveChatKey(signer.sk.slice(0, 32), 'ed25519', owner.addr);
  const pay = (note: string, intra: number) =>
    payment(note, owner.addr, owner.addr, signer, 20, intra);
  chain.push(
    pay(createKeyRegistrationNote(current.publicKey), 0),
    pay(v3(current.pk, signer.addr), 1)
  );
  return {
    accountAddress: owner.addr,
    current,
    previous: [],
    complete: true,
    revoked: false,
  };
}

async function registerFalcon(owner: TestAccount) {
  signers.set(owner.addr, falcon.address);
  const key = deriveChatKey(entropy, 'falcon1024', owner.addr);
  for (const [i, note] of [
    createKeyRegistrationNote(key.publicKey),
    v3(key.pk, falcon.address, 'falcon1024'),
  ].entries()) {
    const tx = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: owner.addr,
      receiver: owner.addr,
      amount: 0,
      note: new TextEncoder().encode(note),
      suggestedParams: { ...params, flatFee: true, fee: 3000n },
    });
    chain.push(
      decodePayment(indexedPayment(await signWithEntropy(entropy, tx), 30, i))
    );
  }
}

function wallet(type = AccountType.STANDARD, authType = AccountType.STANDARD) {
  const accounts = [
    { id: 'creator', address: a.addr, type, backupVerified: true },
    {
      id: 'auth',
      address: c.addr,
      type: authType,
      backupVerified: true,
    },
    {
      id: 'pq',
      address: falcon.address,
      salt: falcon.salt,
      type: AccountType.FALCON,
      scheme: 'f1',
      backupVerified: true,
    },
  ];
  disk.set('voi_wallet_metadata', JSON.stringify({ accounts }));
}

beforeAll(async () => {
  await whenFalconReady();
  falcon = deriveFalcon(entropy);
  // Expo has no native random source in Jest.
  getCrypto().getRandomBytes = async (size) => {
    const buffer = new Uint8Array(randomBytes(size));
    random.push(buffer);
    return buffer;
  };
});
beforeEach(() => {
  wallet();
  signers.clear();
  readSigner.mockImplementation(async (account: string) => ({
    isRekeyed: signers.has(account),
    authAddress: signers.get(account),
  }));
  suggested.mockReset().mockResolvedValue(params);
  const service = NetworkService.getInstance();
  service.getSuggestedParams = suggested;
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue(service);
});
afterEach(() => {
  jest.restoreAllMocks();
  setActiveNetworkResolver(messagingNetworkId);
  expect(
    random.splice(0).every((buffer) => buffer.every((byte) => byte === 0))
  ).toBe(true);
});

it.each([
  [2, 671, 1000n, 2000n],
  [8, 1823, 1080n, 8080n],
  [16, 3359, 1234n, 16234n],
] as const)(
  'creates one reviewed group for %i members that each can open',
  async (n, size, fee, fees) => {
    const members = addresses.slice(0, n);
    const rings = owners
      .slice(0, n)
      .map((owner) => register(owner, owner === a ? c : owner));
    const built = await buildGroupCreation({ ...request, members });
    expect(built).toEqual({
      networkId,
      account: a.addr,
      auth: c.addr,
      fees,
      lastValid: 230n,
      group: expect.any(String),
      transactions: expect.any(Array),
    });
    expect(registerWalletBuiltGroup).toHaveBeenCalledTimes(1);
    expect(registerWalletBuiltGroup).toHaveBeenCalledWith(
      built.transactions,
      networkId,
      expect.any(Number),
      GROUP_REVIEW_TTL_MS
    );
    const txns = built.transactions.map(decode);
    expect(txns).toHaveLength(n);
    expect(isOneGroup(txns)).toBe(true);
    expect(txns[0].payment?.receiver.toString()).toBe(built.group);
    expect(
      txns
        .slice(1)
        .map((tx) => tx.payment?.receiver.toString())
        .sort()
    ).toEqual(members.slice(1).sort());
    const indexed = txns.map((tx, i) => {
      expect(tx.fee).toBe(i ? 1000n : fee);
      expect(tx.note.length).toBe(i ? 59 : size);
      expect(tx.sender.toString()).toBe(a.addr);
      expect(tx.genesisHash).toEqual(params.genesisHash);
      return decodePayment(indexedPayment(tx.signTxn(c.sk), 31, i));
    });
    for (const ring of rings) {
      const account = ring.accountAddress;
      expect(readSigner).toHaveBeenCalledWith(account, true, true);
      const invite = indexed
        .slice(1)
        .find((tx) => tx.paymentTransaction?.receiver === account);
      const opened = await acceptCreate({
        candidates: [indexed[0]],
        invite,
        ring,
      });
      if (opened.kind !== 'opened') throw Error(opened.reason);
      expect(opened.list.name).toBe(request.name);
      expect(opened.list.threshold).toBe(request.threshold);
      expect(opened.list.members.find((m) => m.account === account)).toEqual({
        account,
        signer: signers.get(account) ?? account,
        chatKey: ring.current.publicKey,
      });
      opened.groupKey.fill(0);
    }
  }
);

it('settles the signed per-byte cost including the group and rekey fields', async () => {
  register(a, c);
  register(b);
  suggested.mockResolvedValue({ ...params, fee: 5n });
  const built = await buildGroupCreation(request);
  const txns = built.transactions.map(decode);
  expect(isOneGroup(txns)).toBe(true);
  for (const tx of txns)
    expect(tx.fee).toBe(5n * BigInt(tx.signTxn(c.sk).length));
});

describe('refusal before review', () => {
  afterEach(() => expect(registerWalletBuiltGroup).not.toHaveBeenCalled());
  async function refused(
    account: string,
    reason: string,
    members = request.members
  ) {
    const result = buildGroupCreation({ ...request, members });
    await expect(result).rejects.toBeInstanceOf(GroupMemberError);
    await expect(result).rejects.toMatchObject({ account, reason });
  }

  it('names a member with no chat key', async () => {
    register(a);
    await refused(b.addr, 'none');
  });
  it('requires a current key for the creator too', async () => {
    register(b);
    await refused(a.addr, 'none');
  });
  it('rejects a v1-only key', async () => {
    register(a);
    register(b);
    chain.pop();
    await refused(b.addr, 'v1-only');
  });
  it('rejects an outdated registration', async () => {
    register(a);
    register(b);
    signers.set(b.addr, outsider.addr);
    await refused(b.addr, 'out-of-date');
  });
  it('distinguishes an unchecked registration', async () => {
    register(a);
    register(b);
    chain[3].signature = undefined;
    await refused(b.addr, 'unchecked');
  });
  it('refuses a bad registration signature', async () => {
    register(a);
    register(b);
    chain[3].signature!.sig![0] ^= 1;
    await refused(b.addr, 'failed');
  });
  it('names the member whose records could not be read', async () => {
    register(a);
    register(b);
    const read = search.getMockImplementation()!;
    search.mockImplementation((q) =>
      q.address === b.addr ? Promise.reject(Error('indexer down')) : read(q)
    );
    await refused(b.addr, 'failed');
  });
  it('rejects an unavailable fresh auth address', async () => {
    register(a);
    register(b);
    readSigner.mockImplementation(async (address: string) => ({
      isRekeyed: false,
      unavailable: address === b.addr,
    }));
    await refused(b.addr, 'failed');
  });
  it('refuses a duplicate account', async () => {
    register(a);
    register(b);
    await refused(b.addr, 'duplicate-account', [a.addr, b.addr, b.addr]);
  });
  it('refuses distinct accounts with one signer', async () => {
    register(a);
    register(b, a);
    await refused(b.addr, 'duplicate-signer');
  });
  it('refuses a Falcon member', async () => {
    register(a);
    await registerFalcon(b);
    await refused(b.addr, 'falcon');
  });
  it('refuses a Falcon creator', async () => {
    await registerFalcon(a);
    register(b);
    await refused(a.addr, 'falcon');
  });
  it.each([AccountType.LEDGER, AccountType.REMOTE_SIGNER])(
    'refuses a %s creator',
    async (type) => {
      wallet(type);
      register(a);
      register(b);
      await refused(a.addr, 'unsupported-route');
    }
  );
  it('refuses a creator rekeyed to an airgap signer', async () => {
    wallet(AccountType.STANDARD, AccountType.REMOTE_SIGNER);
    register(a, c);
    register(b);
    await refused(a.addr, 'unsupported-route');
  });
  it('refuses a creator whose signing key changes between the reads', async () => {
    register(a);
    register(b);
    let reads = 0;
    readSigner.mockImplementation(async (address: string) =>
      address === a.addr && reads++ === 0
        ? { isRekeyed: true, authAddress: c.addr }
        : { isRekeyed: false }
    );
    await refused(a.addr, 'out-of-date');
    expect(reads).toBe(2);
  });
  it('refuses a seventeenth member', async () => {
    owners.forEach((owner) => register(owner));
    await refused(addresses[16], 'limit', addresses);
  });
  it('requires the creator in the list', async () => {
    register(a);
    register(b);
    register(c);
    await expect(
      buildGroupCreation({ ...request, members: [b.addr, c.addr] })
    ).rejects.toThrow(/creator/i);
  });
  it('requires at least two members', async () => {
    register(a);
    await expect(
      buildGroupCreation({ ...request, members: [a.addr], threshold: 1 })
    ).rejects.toThrow(/members/i);
  });
  it.each([0, 1.5, 3])('rejects threshold %s', async (threshold) => {
    register(a);
    register(b);
    await expect(buildGroupCreation({ ...request, threshold })).rejects.toThrow(
      /threshold/i
    );
  });
  it.each(['', request.name + 'a'])(
    'rejects invalid UTF-8 name length for "%s"',
    async (name) => {
      register(a);
      register(b);
      await expect(buildGroupCreation({ ...request, name })).rejects.toThrow(
        /name/i
      );
    }
  );
  it('checks the active network before reading', async () => {
    register(a);
    register(b);
    setActiveNetworkResolver(() => NetworkId.ALGORAND_MAINNET);
    await expect(buildGroupCreation(request)).rejects.toBeInstanceOf(
      NetworkChangedError
    );
    expect(readSigner).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
  });
  it('checks the active network again after reading', async () => {
    register(a);
    register(b);
    suggested.mockImplementation(async () => {
      setActiveNetworkResolver(() => NetworkId.ALGORAND_MAINNET);
      return params;
    });
    await expect(buildGroupCreation(request)).rejects.toBeInstanceOf(
      NetworkChangedError
    );
  });
  it('rejects a different genesis hash', async () => {
    register(a);
    register(b);
    suggested.mockResolvedValue({ ...params, genesisHash: bytes(12) });
    await expect(buildGroupCreation(request)).rejects.toThrow(/check/i);
  });
});

describe('unused group address', () => {
  beforeEach(() => {
    register(a);
    register(b);
  });
  const orders = [pair, pair.slice().reverse()];
  const groups = orders.map((order) =>
    groupAddress(
      2,
      order.map((m) => m.signer)
    )
  );
  const tried = () =>
    readSigner.mock.calls
      .map(([address]) => address)
      .filter((address) => groups.includes(address));

  it('skips a create from a proposed invitee and ignores an outsider', async () => {
    const read = search.getMockImplementation()!;
    search.mockImplementation(async (q) => {
      if (!groups.includes(q.address)) return read(q);
      const first = tried().length === 1;
      const sender = first ? b : outsider;
      const members = orders[groups.indexOf(q.address)];
      const note = creation(
        { name: 'Earlier', threshold: 2, members },
        q.address,
        sender.addr
      );
      return { transactions: [note.candidate(sender)] };
    });
    const built = await buildGroupCreation(request);
    expect(tried()).toHaveLength(2);
    expect(new Set(tried())).toEqual(new Set(groups));
    expect(built.group).toBe(tried()[1]);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        address: tried()[0],
        role: 'receiver',
        prefix: 'voi-grp:v1:AQAA',
      })
    );
  });

  it('skips an address used by another account under a proposed signer', async () => {
    const read = search.getMockImplementation()!;
    search.mockImplementation(async (q) => {
      if (!groups.includes(q.address) || tried().length !== 1) return read(q);
      const earlier = creation(
        {
          name: 'Earlier',
          threshold: 2,
          members: orders[groups.indexOf(q.address)],
        },
        q.address,
        outsider.addr
      );
      return { transactions: [earlier.candidate(b)] };
    });
    const built = await buildGroupCreation(request);
    expect(tried()).toHaveLength(2);
    expect(built.group).toBe(tried()[1]);
  });

  it('skips an address with an auth address', async () => {
    readSigner.mockImplementation(async (address: string) =>
      groups.includes(address) && tried().length === 1
        ? { isRekeyed: true, authAddress: outsider.addr }
        : { isRekeyed: false }
    );
    const built = await buildGroupCreation(request);
    expect(tried()).toHaveLength(2);
    expect(new Set(tried())).toEqual(new Set(groups));
    expect(built.group).toBe(tried()[1]);
  });

  it.each([
    [2, 2],
    [4, 10],
  ])('exhausts distinct orders once for %i members', async (n, attempts) => {
    const members = addresses.slice(0, n);
    owners.slice(2, n).forEach((owner) => register(owner));
    const seen: string[] = [];
    readSigner.mockImplementation(async (address: string) => {
      if (members.includes(address)) return { isRekeyed: false };
      seen.push(address);
      return { isRekeyed: true, authAddress: outsider.addr };
    });
    await expect(buildGroupCreation({ ...request, members })).rejects.toThrow(
      'You already have a group with these people and this approval setting.'
    );
    expect(seen).toHaveLength(attempts);
    expect(new Set(seen).size).toBe(attempts);
    expect(registerWalletBuiltGroup).not.toHaveBeenCalled();
  });

  it.each(['node', 'indexer'])('stops on a failed %s read', async (source) => {
    if (source === 'node') {
      readSigner.mockImplementation(async (address: string) => ({
        isRekeyed: false,
        unavailable: groups.includes(address),
      }));
    } else {
      const read = search.getMockImplementation()!;
      search.mockImplementation((q) =>
        groups.includes(q.address) ? Promise.reject(Error('offline')) : read(q)
      );
    }
    await expect(buildGroupCreation(request)).rejects.toThrow();
    expect(tried()).toHaveLength(1);
    expect(registerWalletBuiltGroup).not.toHaveBeenCalled();
  });
});

describe('checking signed groups', () => {
  const message = 'Group differs from review';
  it.each([
    'changed bytes',
    'another order',
    'missing signature',
    'missing transaction',
    'another signer',
  ])('refuses %s', async (change) => {
    register(a, c);
    register(b);
    const built = await buildGroupCreation(request);
    const txns = built.transactions.map(decode);
    const signed = txns.map((tx) => tx.signTxn(c.sk));
    expect(() => assertSignedGroup(built, signed, message)).not.toThrow();
    switch (change) {
      case 'changed bytes':
        txns[1].note[15] ^= 1;
        signed[1] = txns[1].signTxn(c.sk);
        break;
      case 'another order':
        signed.reverse();
        break;
      case 'missing signature': {
        const { txn, sgnr } = algosdk.decodeSignedTransaction(signed[1]);
        signed[1] = algosdk.encodeMsgpack(
          new algosdk.SignedTransaction({ txn, sgnr })
        );
        break;
      }
      case 'missing transaction':
        signed.pop();
        break;
      case 'another signer':
        signed[1] = txns[1].signTxn(a.sk);
        break;
    }
    expect(() => assertSignedGroup(built, signed, message)).toThrow(message);
  });
});

it('rejects a group name that is empty after cleaning', async () => {
  register(a);
  register(b);
  await expect(
    buildGroupCreation({ ...request, name: ' \u200b\u202e ' })
  ).rejects.toThrow('Invalid group name.');
  expect(registerWalletBuiltGroup).not.toHaveBeenCalled();
});

describe.each([false, true])('creation quote, rekeyed=%s', (rekeyed) => {
  it.each([2, 8, 16])(
    'matches signed-size and minimum fees with %i members',
    async (n) => {
      const members = addresses.slice(0, n);
      owners
        .slice(0, n)
        .forEach((owner) =>
          register(owner, owner === a && rekeyed ? c : owner)
        );
      for (const [name, fee] of [
        ['Hi', 0n],
        [request.name, 0n],
        ['Hi', 7n],
        [request.name, 7n],
      ] as const) {
        suggested.mockResolvedValue({ ...params, fee });
        const quote = await quoteCreation(
          a.addr,
          n,
          new TextEncoder().encode(name).length
        );
        expect(quote).toBe(
          (await buildGroupCreation({ ...request, members, name })).fees
        );
      }
    }
  );
});
it('rechecks each signer when choosing a member or opening a draft', async () => {
  register(a);
  register(b);
  expect(await checkCreator(a.addr)).toMatchObject({ signer: a.addr });
  expect(await readMember(b.addr)).toMatchObject({ signer: b.addr });
  signers.set(a.addr, c.addr);
  signers.set(b.addr, c.addr);
  await expect(checkCreator(a.addr)).rejects.toMatchObject({
    account: a.addr,
    reason: 'out-of-date',
  });
  await expect(readMember(b.addr)).rejects.toMatchObject({
    account: b.addr,
    reason: 'out-of-date',
  });
});

it('waits for the creation to appear in the sender search used by account discovery', async () => {
  const { group, candidate } = creation();
  const tx = candidate();
  chain.push(tx);
  const read = search.getMockImplementation()!;
  let visible = false;
  search.mockImplementation(async (q) => {
    if (q.role === 'sender' && !visible) {
      visible = true;
      return { transactions: [] };
    }
    return read(q);
  });
  await waitForCreation(
    {
      account: a.addr,
      group,
      networkId,
      auth: a.addr,
      transactions: [],
      fees: 0n,
      lastValid: 220n,
    },
    tx.id!
  );
  expect(search).toHaveBeenCalledTimes(2);
  expect(search).toHaveBeenLastCalledWith(
    expect.objectContaining({ address: a.addr, role: 'sender' })
  );
});
