import { deferred } from '../../messaging/groups/__tests__/reads';
import algosdk from 'algosdk';
import { ledgerAlgorandService } from '@/services/ledger/algorand';
import { ledgerTransportService } from '@/services/ledger/transport';
import { getLedgerActivity } from '@/services/ledger/activity';
import nacl from 'tweetnacl';
import { AccountType } from '@/types/wallet';
import type { NetworkId } from '@/types/network';
import { NetworkService } from '@/services/network';
import { MultiAccountWalletService } from '@/services/wallet';
import { messagingNetworkId } from '../../messaging/messagingNetwork';
import {
  a,
  b,
  outsider,
  bytes,
  list,
} from '../../messaging/groups/__tests__/fixtures';
import {
  group,
  funded,
  params,
  pay,
  signers,
} from '../../messaging/groups/__tests__/proposalFixtures';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { AppLockSignal } from '../appLockState';
import { registerFreshAuthPrompter, withFreshAuth } from '../freshAuth';
import { SecureKeyManager } from '../keyManager';

import {
  malformed,
  rawList,
  smaller,
  changeTx,
  threshold,
} from '../../messaging/groups/__tests__/changeFixtures';
import * as paymentShape from '../../messaging/groups/proposalShape';

const input = {
  networkId: messagingNetworkId(),
  group,
  groupSigner: group,
  signers,
  threshold: 2,
  signer: a.addr,
  txns: [pay()],
  reason: 'approve_group_payment' as const,
};
let type: AccountType;
let read: jest.SpyInstance;
let unregister: () => void;
beforeEach(() => {
  type = AccountType.STANDARD;
  jest
    .spyOn(MultiAccountWalletService, 'getCurrentWallet')
    .mockImplementation(
      async () =>
        ({ accounts: [{ type, address: a.addr, id: 'test' }] }) as never
    );
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    getSuggestedParams: async () => params,
  } as unknown as NetworkService);
  read = jest
    .spyOn(AccountSecureStorage, 'getPrivateKey')
    .mockResolvedValue(a.sk.slice());
  unregister = registerFreshAuthPrompter(async () => true);
});
afterEach(() => {
  unregister();
  jest.restoreAllMocks();
});
const sign = (
  request: Parameters<typeof SecureKeyManager.signGroupApproval>[0] = input
) =>
  withFreshAuth('approve_group_payment', (cap) =>
    SecureKeyManager.signGroupApproval(request, cap, '1234')
  );
const invalidPayments = [
  ['another sender', { txns: [pay({ sender: b.addr })] }, 'sender'],
  ['unlisted signer', { signer: outsider.addr }, 'signer'],
  ['unsupported shape', { txns: [pay({ note: bytes(8) })] }, 'Unsupported'],
  ['another network', { networkId: 'other' as NetworkId }, 'network'],
  [
    'another genesis',
    { txns: [pay({ suggestedParams: { ...params, genesisHash: bytes(1) } })] },
    'network',
  ],
] as const;
it.each(invalidPayments)(
  'refuses %s before reading a key',
  async (_, changes, error) => {
    await expect(sign({ ...input, ...changes })).rejects.toThrow(error);
    expect(read).not.toHaveBeenCalled();
  }
);
it.each([AccountType.REKEYED, AccountType.FALCON, AccountType.WATCH])(
  'refuses a %s record before reading a key',
  async (value) => {
    type = value;
    await expect(sign()).rejects.toThrow('software');
    expect(read).not.toHaveBeenCalled();
  }
);
it('refuses an expired capability', async () => {
  const cap = await withFreshAuth(
    'approve_group_payment',
    async (value) => value
  );
  await expect(SecureKeyManager.signGroupApproval(input, cap)).rejects.toThrow(
    'Authentication failed'
  );
  expect(read).not.toHaveBeenCalled();
});
it('refuses authentication for another reason', async () => {
  await expect(
    withFreshAuth('export_backup', (cap) =>
      SecureKeyManager.signGroupApproval(input, cap)
    )
  ).rejects.toThrow('Authentication failed');
  expect(read).not.toHaveBeenCalled();
});
it('refuses a capability made for the other group payment reason', async () => {
  await expect(
    withFreshAuth('propose_group_payment', (cap) =>
      SecureKeyManager.signGroupApproval(input, cap, '1234')
    )
  ).rejects.toThrow('Authentication failed');
  expect(read).not.toHaveBeenCalled();
});
it('refuses a locked wallet before reading a key', async () => {
  AppLockSignal.setUnlocked(false);
  await expect(sign()).rejects.toThrow('locked');
  expect(read).not.toHaveBeenCalled();
});
it('checks the lock again after reading and clears the key', async () => {
  const key = a.sk.slice();
  read.mockImplementation(async () => {
    AppLockSignal.setUnlocked(false);
    return key;
  });
  await expect(sign()).rejects.toThrow('locked');
  expect(key.some(Boolean)).toBe(false);
});
it('refuses a different seed even with the listed public key appended', async () => {
  const key = b.sk.slice();
  key.set(a.pk, 32);
  read.mockResolvedValue(key);
  await expect(sign()).rejects.toThrow('key');
  expect(key.some(Boolean)).toBe(false);
});
it.each(['approve_group_payment', 'propose_group_payment'] as const)(
  'signs each transaction once and clears the key for %s',
  async (reason) => {
    const key = a.sk.slice();
    read.mockResolvedValue(key);
    const txns = funded();
    const signatures = await withFreshAuth(reason, (cap) =>
      SecureKeyManager.signGroupApproval(
        { ...input, txns, reason },
        cap,
        '1234'
      )
    );
    expect(read).toHaveBeenCalledWith('test', '1234');
    expect(key.some(Boolean)).toBe(false);
    expect(signatures).toHaveLength(2);
    txns.forEach((tx, i) =>
      expect(
        nacl.sign.detached.verify(tx.bytesToSign(), signatures[i], a.pk)
      ).toBe(true)
    );
  }
);

const changeInput = {
  ...input,
  current: rawList(list),
  change: rawList(smaller),
  txns: [changeTx()],
  reason: 'approve_group_change' as const,
};
const authorize = (
  request: Parameters<typeof SecureKeyManager.signGroupApproval>[0]
) =>
  withFreshAuth(request.reason, (cap) =>
    SecureKeyManager.signGroupApproval(request, cap, '1234')
  );
it.each(malformed())(
  'refuses a change with %s before key access',
  async (name, tx, roster) => {
    await expect(
      authorize({ ...changeInput, txns: [tx], change: rawList(roster) })
    ).rejects.toThrow(
      name === 'another sender'
        ? /sender/
        : name.startsWith('another genesis')
          ? /network/
          : /Unsupported group change/
    );
    expect(read).not.toHaveBeenCalled();
  }
);
it.each([
  [
    'a payment reason',
    { ...changeInput, reason: input.reason },
    /reason.*change/i,
  ],
  [
    'a change reason on a payment',
    { ...input, reason: changeInput.reason },
    /reason.*payment/i,
  ],
  [
    'two transactions',
    { ...changeInput, txns: [changeTx(), changeTx()] },
    /Unsupported group change/,
  ],
  [
    'a different current multisig',
    { ...changeInput, current: rawList(threshold) },
    /current list/i,
  ],
  ['no current list', { ...changeInput, current: undefined }, /current list/i],
  [
    'a mismatched group signer',
    { ...input, groupSigner: b.addr },
    /group signer/i,
  ],
  [
    'a reordered signer list',
    { ...changeInput, signers: [...signers].reverse() },
    /group signer/i,
  ],
] as const)('refuses %s before signing', async (_, request, error) => {
  await expect(authorize(request)).rejects.toThrow(error);
  expect(read).not.toHaveBeenCalled();
});
it('rejects a payment rekey before classifying payments', async () => {
  const classify = jest.spyOn(paymentShape, 'classifyProposal');
  await expect(
    sign({ ...input, txns: [pay({ rekeyTo: b.addr })] })
  ).rejects.toThrow(/rekey/i);
  expect(classify).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
it.each(['approve_group_change', 'propose_group_change'] as const)(
  'signs only the reviewed change for %s',
  async (reason) => {
    const [sig] = await authorize({ ...changeInput, reason });
    expect(nacl.sign.detached.verify(changeTx().bytesToSign(), sig, a.pk)).toBe(
      true
    );
  }
);
describe('Ledger approvals', () => {
  let device: jest.SpyInstance;
  let signer = a;
  let address = a.addr;
  let lock = false;
  beforeEach(() => {
    signer = a;
    address = a.addr;
    lock = false;
    jest
      .spyOn(MultiAccountWalletService, 'getCurrentWallet')
      .mockImplementation(
        async () =>
          ({
            accounts: [
              {
                type: AccountType.LEDGER,
                address,
                id: 'test',
                deviceId: 'dev',
                derivationIndex: 3,
              },
            ],
          }) as never
      );
    jest
      .spyOn(ledgerTransportService, 'getConnectedDevice')
      .mockReturnValue({ id: 'dev', connected: true } as never);
    jest
      .spyOn(MultiAccountWalletService, 'updateLedgerAccountDevice')
      .mockResolvedValue(undefined as never);
    jest
      .spyOn(ledgerAlgorandService, 'verifyApp')
      .mockResolvedValue({ name: 'Algorand', version: '2.7.4', flags: 0 });
    device = jest
      .spyOn(ledgerAlgorandService, 'signTransaction')
      .mockImplementation(async ({ transaction }) => {
        expect(getLedgerActivity()).toMatchObject({
          kind: 'sign',
          deviceId: 'dev',
          step: 'first',
        });
        if (lock) AppLockSignal.setUnlocked(false);
        return {
          signature: nacl.sign.detached(
            (transaction as algosdk.Transaction).bytesToSign(),
            signer.sk
          ),
        } as never;
      });
  });
  afterEach(() => {
    expect(getLedgerActivity()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  it('signs each payment transaction with the member index', async () => {
    const txns = funded();
    const signatures = await sign({ ...input, txns });
    expect(device).toHaveBeenCalledTimes(2);
    txns.forEach((tx, i) => {
      expect(
        nacl.sign.detached.verify(tx.bytesToSign(), signatures[i], a.pk)
      ).toBe(true);
      expect(Object.keys(device.mock.calls[i][0]).sort()).toEqual([
        'derivationIndex',
        'transaction',
      ]);
      expect(device.mock.calls[i][0].derivationIndex).toBe(3);
    });
  });
  it('signs the reviewed membership change', async () => {
    const [sig] = await authorize(changeInput);
    expect(nacl.sign.detached.verify(changeTx().bytesToSign(), sig, a.pk)).toBe(
      true
    );
  });
  it('refuses a signature from another device key', async () => {
    signer = b;
    await expect(sign()).rejects.toMatchObject({
      code: 'LEDGER_WRONG_ACCOUNT',
    });
  });
  it('stops on lock during signing', async () => {
    lock = true;
    await expect(sign({ ...input, txns: funded() })).rejects.toThrow(/locked/);
    expect(device).toHaveBeenCalledTimes(1);
  });
  it('cancels a stalled approval without returning partial signatures', async () => {
    const started = deferred();
    const txns = funded();
    device
      .mockImplementationOnce(async () => ({
        signature: nacl.sign.detached(txns[0].bytesToSign(), a.sk),
      }))
      .mockImplementationOnce(() => {
        started.resolve();
        return new Promise(() => {});
      });
    const result = sign({ ...input, txns });
    await started.promise;
    getLedgerActivity()!.cancel();
    await expect(result).rejects.toThrow(/^Signing cancelled$/);
    expect(device).toHaveBeenCalledTimes(2);
  });
  it('never asks the device after an abort', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sign({ ...input, signal: controller.signal })).rejects.toThrow(
      /cancel/i
    );
    expect(device).not.toHaveBeenCalled();
  });
  it.each(invalidPayments)(
    'refuses %s before asking the device',
    async (_, changes, error) => {
      await expect(sign({ ...input, ...changes })).rejects.toThrow(error);
      expect(device).not.toHaveBeenCalled();
    }
  );
  it('assembles a mixed multisig with a software member', async () => {
    signer = b;
    address = b.addr;
    const [sig] = await sign({ ...input, signer: b.addr });
    const tx = input.txns[0];
    const metadata = { version: 1, threshold: 2, addrs: signers };
    let blob = algosdk.createMultisigTransaction(tx, metadata);
    blob = algosdk.appendSignRawMultisigSignature(
      blob,
      metadata,
      a.addr,
      nacl.sign.detached(tx.bytesToSign(), a.sk)
    ).blob;
    blob = algosdk.appendSignRawMultisigSignature(
      blob,
      metadata,
      b.addr,
      sig
    ).blob;
    const { msig } = algosdk.decodeSignedTransaction(blob);
    expect(
      algosdk.verifyMultisig(
        tx.bytesToSign(),
        msig!,
        algosdk.multisigAddress(metadata).publicKey
      )
    ).toBe(true);
  });
});
