import { WalletConnectV1Client } from '../client';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import { MultiAccountWalletService } from '@/services/wallet';
import { createSessionApprovalResponse } from '../protocol';
import { AccountMetadata, AccountType } from '@/types/wallet';

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { getSigningInfo: jest.fn() },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: jest.fn() },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../protocol', () => ({
  createSessionApprovalResponse: jest.fn(() => ({})),
  encryptResponse: jest.fn(async () => 'encrypted'),
}));

it.each(['eligible', 'ineligible', 'error', 'unsupported'])(
  'v1 probes Algorand and fails closed when %s',
  async (answer) => {
    const selected = {
      id: 'rk',
      address: 'RK',
      type: AccountType.REKEYED,
      canSign: answer !== 'eligible',
    } as AccountMetadata;
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([selected]);
    jest.mocked(Keys.getSigningInfo).mockReset();
    if (answer === 'error') {
      jest.mocked(Keys.getSigningInfo).mockRejectedValue(new Error('offline'));
    } else {
      jest.mocked(Keys.getSigningInfo).mockResolvedValue({
        signingAddress: 'RK',
        isRekeyed: true,
        scheme: 'ed25519' as const,
        canSign: answer === 'eligible',
      });
    }
    const socket = {
      onTopicMessage: jest.fn(),
      subscribeToTopic: jest.fn(),
      publishToTopic: jest.fn(),
      ready: async () => {},
    };
    const client = new WalletConnectV1Client();
    Object.assign(client, {
      config: { key: 'placeholder' },
      socket,
      clientId: 'client',
      sessionData: {
        chainId: answer === 'unsupported' ? 123 : 416001,
        peerId: 'peer',
        handshakeId: 0,
      },
      storeSession: jest.fn(),
    });
    if (answer === 'eligible') {
      await client.approveSession(['RK'], undefined, 0);
      expect(createSessionApprovalResponse).toHaveBeenCalledWith(
        0,
        true,
        416001,
        ['RK'],
        expect.anything(),
        'client'
      );
      expect(socket.publishToTopic).toHaveBeenCalledTimes(1);
    } else {
      await expect(client.approveSession(['RK'], undefined, 0)).rejects.toThrow(
        answer === 'unsupported'
          ? 'Unsupported v1 chain'
          : 'No signable accounts available'
      );
      expect(socket.publishToTopic).not.toHaveBeenCalled();
    }
    if (answer === 'unsupported')
      expect(Keys.getSigningInfo).not.toHaveBeenCalled();
    else
      expect(Keys.getSigningInfo).toHaveBeenCalledWith(
        'RK',
        'algorand-mainnet'
      );
  }
);

it('v1 shares an address once when the wallet holds two entries for it', async () => {
  const entry = (id: string, address: string) =>
    ({ id, address, type: AccountType.STANDARD }) as AccountMetadata;
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([
      entry('first', 'AAAA'),
      entry('second', 'AAAA'),
      entry('other', 'BBBB'),
    ]);
  jest
    .mocked(Keys.getSigningInfo)
    .mockReset()
    .mockResolvedValue({
      signingAddress: 'AAAA',
      isRekeyed: false,
      scheme: 'ed25519' as const,
      canSign: true,
    });
  const client = new WalletConnectV1Client();
  Object.assign(client, {
    config: { key: 'placeholder' },
    socket: {
      onTopicMessage: jest.fn(),
      subscribeToTopic: jest.fn(),
      publishToTopic: jest.fn(),
      ready: async () => {},
    },
    clientId: 'client',
    sessionData: { chainId: 416001, peerId: 'peer', handshakeId: 0 },
    storeSession: jest.fn(),
  });
  await client.approveSession(['AAAA', 'BBBB'], undefined, 0);
  expect(createSessionApprovalResponse).toHaveBeenCalledWith(
    0,
    true,
    416001,
    ['AAAA', 'BBBB'],
    expect.anything(),
    'client'
  );
});
