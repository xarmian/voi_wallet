import '../../messaging/groups/__tests__/reads';
import { NetworkService } from '@/services/network';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  group,
  params,
} from '../../messaging/groups/__tests__/proposalFixtures';
import { b } from '../../messaging/groups/__tests__/fixtures';
import { messagingNetworkId } from '../../messaging/messagingNetwork';
import { Arc200TransactionService } from '../arc200';

afterEach(() => jest.restoreAllMocks());
it.each([true, false])(
  'uses simulation success %s for a group without resolving a wallet route',
  async (success) => {
    jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
      getSuggestedParams: async () => params,
      getAlgodClient: () => ({
        simulateTransactions: () => ({
          do: async () => {
            if (!success) throw Error('Unavailable');
            return { txnGroups: [{ txnResults: [{ txnResult: {} }] }] };
          },
        }),
      }),
    } as unknown as NetworkService);
    const route = jest
      .spyOn(SecureKeyManager, 'resolveSigningRoute')
      .mockResolvedValue({ kind: 'software', signingAddress: b.addr });
    jest
      .spyOn(MultiAccountWalletService, 'getAllAccounts')
      .mockResolvedValue([]);
    const input = {
      from: group,
      to: b.addr,
      amount: 12,
      contractId: 42,
      networkId: messagingNetworkId(),
    };
    const built = await Arc200TransactionService.buildArc200TransferGroup({
      ...input,
      groupSender: true,
    });
    expect(built.needsMbrPayment).toBe(!success);
    expect(built.transactions.every((tx) => !tx.note.length)).toBe(true);
    expect(route).not.toHaveBeenCalled();
    expect(
      (await Arc200TransactionService.buildArc200TransferGroup(input))
        .needsMbrPayment
    ).toBe(true);
  }
);
