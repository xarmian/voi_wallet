import './reads';
import algosdk from 'algosdk';
import { TransactionService } from '@/services/transactions';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountType } from '@/types/wallet';
import { a, c, authMap, bytes, created, nonce } from './fixtures';
import { bodies, funded, group, params } from './proposalFixtures';
import * as crypto from '../../crypto';
import * as reads from '../sendReads';
import { keyToSendUnder } from '../sendKey';
import { GroupHistory } from '../session';
import { sendProposalNote } from '../send';
import { decodeNote } from '../codec';
import { open } from '../groupKeys';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { NetworkService } from '@/services/network';

jest.setTimeout(30_000);

let create: Awaited<ReturnType<typeof created>>;
beforeAll(async () => {
  create = await created();
});
beforeEach(() => {
  jest.spyOn(MultiAccountWalletService, 'getCurrentWallet').mockResolvedValue({
    accounts: [{ address: a.addr, type: AccountType.STANDARD }],
  } as never);
  jest.spyOn(crypto, 'generateNonce').mockResolvedValue(nonce);
  jest.spyOn(reads, 'checkSend').mockResolvedValue({
    ctx: {
      account: a.addr,
      group,
      live: { keys: [create], lists: new GroupHistory(create) },
      check: () => {},
    },
    first: false,
    invites: [],
    latest: create,
    quote: { total: 1000n },
    decision: { kind: 'send', key: keyToSendUnder(create, authMap) },
  } as never);
});
afterEach(() => jest.restoreAllMocks());
const other = algosdk.decodeAddress(c.addr);
type Change = (txn: any) => void;
const changes: [string, Change][] = [
  ['sender', (t) => (t.sender = other)],
  ['receiver', (t) => (t.payment.receiver = other)],
  ['amount', (t) => (t.payment.amount = 1n)],
  ['close', (t) => (t.payment.closeRemainderTo = other)],
  ['rekey', (t) => (t.rekeyTo = other)],
  ['lease', (t) => (t.lease = bytes(1))],
  ['group', (t) => (t.group = bytes(1))],
  ['type', (t) => (t.type = 'keyreg')],
  ['missing note', (t) => (t.note = new Uint8Array())],
  ['changed note', (t) => (t.note[40] ^= 1)],
  ['longer note', (t) => (t.note = Uint8Array.of(...t.note, 1))],
  ['missing genesis', (t) => (t.genesisHash = undefined)],
  ['wrong genesis', (t) => (t.genesisHash = bytes(1))],
  [
    'amount and fee',
    (t) => {
      t.payment.amount = 1n;
      t.fee = 3000n;
    },
  ],
  ['extra transaction', () => {}],
  ['higher fee', (t) => (t.fee = 2001n)],
];
const payloads = bodies(funded());
payloads[0].proposal.description = 'é'.repeat(70);
for (const body of payloads) {
  it(`checks the signed payment for type ${body.type}`, async () => {
    let change: Change | undefined;
    let extra = false;
    const signed = jest.fn();
    jest
      .spyOn(TransactionService, 'sendTransaction')
      .mockImplementation(async (p, _account, _pin, callbacks, options) => {
        const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
          sender: p.from,
          receiver: p.to,
          amount: p.amount,
          note: new TextEncoder().encode(p.note),
          suggestedParams: params,
        });
        change?.(txn);
        options!.beforeSign!(extra ? [txn, txn] : [txn]);
        signed(txn.signTxn(a.sk));
        expect(!!p.payForNoteSize).toBe(body.type === 6);
        const envelope = decodeNote(p.note);
        if (!envelope || envelope === 'unknown' || envelope.type === 3)
          throw Error('Invalid note');
        expect(open(envelope, group, a.addr, create, create.listHash)).toEqual(
          body
        );
        callbacks?.onNetworkSubmit?.();
        return { txId: txn.txID(), confirmed: true };
      });
    const send = () => sendProposalNote(a.addr, group, body, 2000n);
    for (const [field, mutate] of changes) {
      change = mutate;
      extra = field === 'extra transaction';
      await expect(send()).rejects.toThrow(
        field === 'higher fee' ? /fee/i : /Nothing was sent/
      );
      expect(signed).not.toHaveBeenCalled();
    }
    change = undefined;
    extra = false;
    await send();
    expect(signed).toHaveBeenCalledTimes(1);
  });
}

it('charges for the encoded ARC-200 proposal note including its storage payment', async () => {
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    getSuggestedParams: async () => params,
  } as NetworkService);
  jest
    .spyOn(SecureKeyManager, 'resolveSigningRoute')
    .mockResolvedValue({ kind: 'software', signingAddress: a.addr });
  let length = 0;
  jest
    .spyOn(TransactionService, 'sendTransaction')
    .mockImplementation(async (p, _account, _pin, callbacks, options) => {
      expect(p.payForNoteSize).toBe(true);
      const { txn } = await TransactionService.buildVoiTransaction(p);
      length = txn.note.length;
      options!.beforeSign!([txn]);
      callbacks?.onNetworkSubmit?.();
      return { txId: txn.txID(), confirmed: true };
    });
  const { fee } = await sendProposalNote(a.addr, group, payloads[0], 2000n);
  expect(length).toBeGreaterThan(1024);
  expect(fee).toBe(1000n + BigInt(Math.ceil((length - 1024) / 10)));
});
