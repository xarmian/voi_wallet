import '../../messaging/groups/__tests__/reads';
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
} from '../../messaging/groups/__tests__/fixtures';
import {
  funded,
  params,
  pay,
  signers,
} from '../../messaging/groups/__tests__/proposalFixtures';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { AppLockSignal } from '../appLockState';
import { registerFreshAuthPrompter, withFreshAuth } from '../freshAuth';
import { SecureKeyManager } from '../keyManager';

const input = {
  networkId: messagingNetworkId(),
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
it.each([
  ['another sender', { txns: [pay({ sender: b.addr })] }, 'sender'],
  ['unlisted signer', { signer: outsider.addr }, 'signer'],
  ['unsupported shape', { txns: [pay({ note: bytes(8) })] }, 'Unsupported'],
  ['another network', { networkId: 'other' as NetworkId }, 'network'],
  [
    'another genesis',
    { txns: [pay({ suggestedParams: { ...params, genesisHash: bytes(1) } })] },
    'network',
  ],
] as const)('refuses %s before reading a key', async (_, changes, error) => {
  await expect(sign({ ...input, ...changes })).rejects.toThrow(error);
  expect(read).not.toHaveBeenCalled();
});
it.each([AccountType.LEDGER, AccountType.FALCON, AccountType.WATCH])(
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
