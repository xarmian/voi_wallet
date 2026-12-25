// The network check before a review never ends a request the signer would have
// planned. The signer here is the real one; only its leaves are replaced.
const mockApproved = jest.fn<string[], [string, string]>();
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({ getApprovedAccountsForChain: mockApproved }),
  },
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: jest.fn(async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    })),
  },
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { chainIdFor, getNetworkConfig } from '@/services/network/config';
import { UnifiedTransactionSigner } from '@/services/transactions/unifiedSigner';
import { AccountType } from '@/types/wallet';
import { findNetworkMismatch } from '../networkCheck';
import {
  ALGORAND,
  VOI,
  hashWithIdOf,
  missingHash,
  missingHashWithId,
  owner,
  signedOn,
  undecodable,
  unknownHash,
  unsignedOn,
  unsignedWithoutId,
} from './groupFixtures';

type Expected = 'open' | 'end' | 'signer-only';
/** Written for a session on Voi; mirrored below for one on Algorand. */
const groups = (
  right: string,
  wrong: string
): [name: string, group: string[], expected: Expected][] => [
  ['right network', [unsignedOn(right)], 'open'],
  ['right network, no genesis ID', [unsignedWithoutId(right)], 'open'],
  ['wrong network', [unsignedOn(wrong)], 'end'],
  ['wrong network, no genesis ID', [unsignedWithoutId(wrong)], 'end'],
  ['mixed, right first', [unsignedOn(right), unsignedOn(wrong)], 'end'],
  ['mixed, wrong first', [unsignedOn(wrong), unsignedOn(right)], 'end'],
  ['missing hash', [missingHash], 'end'],
  ['missing hash, right genesis ID', [missingHashWithId(right)], 'end'],
  ['missing hash after a right one', [unsignedOn(right), missingHash], 'end'],
  ['unknown hash', [unknownHash], 'end'],
  ['right hash, wrong genesis ID', [hashWithIdOf(right, wrong)], 'end'],
  ['wrong hash, right genesis ID', [hashWithIdOf(wrong, right)], 'end'],
  ['pre-signed, right network', [signedOn(right), unsignedOn(right)], 'open'],
  ['pre-signed, wrong network', [unsignedOn(right), signedOn(wrong)], 'end'],
  ['undecodable', [undecodable], 'signer-only'],
  ['undecodable first', [undecodable, unsignedOn(right)], 'signer-only'],
  ['undecodable, then wrong', [undecodable, unsignedOn(wrong)], 'end'],
  ['empty bytes', ['', unsignedOn(right)], 'signer-only'],
];

describe.each([
  [VOI, ALGORAND],
  [ALGORAND, VOI],
])('a session on %s', (networkId, otherNetworkId) => {
  it.each(groups(networkId, otherNetworkId))(
    '%s',
    async (_name, group, expected) => {
      const chainId = chainIdFor(getNetworkConfig(networkId));
      const approvedAccounts = [`${chainId}:${owner.addr}`];
      mockApproved.mockReturnValue(approvedAccounts);
      const transactions = group.map((txn) => ({ txn }));

      const ended = findNetworkMismatch(transactions, networkId) !== null;
      const refused = await new UnifiedTransactionSigner()
        .planBatch({
          type: 'walletconnect_batch',
          account: { address: owner.addr, type: AccountType.STANDARD },
          walletConnectParams: {
            transactions,
            reviewedSigners: [owner.addr],
            sessionBinding: {
              topic: 'topic',
              chainId,
              networkId,
              approvedAccounts,
            },
          },
        } as never)
        .then(
          () => false,
          () => true
        );

      expect({ ended, refused }).toEqual({
        ended: expected === 'end',
        refused: expected !== 'open',
      });
      if (ended) expect(refused).toBe(true);
    }
  );
});
