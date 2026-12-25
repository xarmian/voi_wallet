import { createCoordinatorTransport } from '../coordinatorTransport';
import { EXIT_ANSWERS } from '../requestCoordinator';
import { WalletConnectService } from '@/services/walletconnect';
import { WalletConnectV1Connections } from '@/services/walletconnect/v1';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: jest.fn() },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: { getInstance: jest.fn() },
}));

const v2 = {
  rejectRequest: jest.fn(async () => {}),
  rejectProposal: jest.fn(async () => {}),
};
const v1 = {
  rejectRequest: jest.fn(async () => {}),
  rejectSession: jest.fn<Promise<void>, [string, number, string?]>(
    async () => {}
  ),
};
const error = { code: -32000, message: 'Request expired.' };
beforeEach(() => {
  jest
    .mocked(WalletConnectService.getInstance)
    .mockReturnValue(v2 as unknown as WalletConnectService);
  jest
    .mocked(WalletConnectV1Connections.getInstance)
    .mockReturnValue(v1 as unknown as WalletConnectV1Connections);
});

it('DEFECT rejectRequestV2 forwards topic, id, code and message', async () => {
  await createCoordinatorTransport().rejectRequestV2('topic', 5, error);
  expect(v2.rejectRequest).toHaveBeenCalledWith('topic', 5, error);
});
it('DEFECT rejectRequestV1 forwards the request topic, id and message', async () => {
  await createCoordinatorTransport().rejectRequestV1(5, error.message, 'hs');
  expect(v1.rejectRequest).toHaveBeenCalledWith('hs', 5, error.message);
});
it('DEFECT rejectProposalV2 forwards id and custom reason', async () => {
  await createCoordinatorTransport().rejectProposalV2(5, 'pairing', error);
  expect(v2.rejectProposal).toHaveBeenCalledWith(5, error);
});
it.each([
  ['a rejection by the person', EXIT_ANSWERS.declined, undefined],
  ['an expiry', EXIT_ANSWERS.expired, 'Request expired.'],
  [
    'an unsupported network',
    EXIT_ANSWERS['unsupported-chain'],
    'Unsupported chains.',
  ],
  [
    'accounts that cannot sign',
    EXIT_ANSWERS['unsupported-accounts'],
    'Unsupported accounts.',
  ],
])(
  'DEFECT rejectProposalV1 names the reviewed request and says why: %s',
  async (_name, answer, message) => {
    await createCoordinatorTransport().rejectProposalV1(7, 'pairing', answer);
    expect(v1.rejectSession.mock.calls).toEqual([['pairing', 7, message]]);
  }
);
