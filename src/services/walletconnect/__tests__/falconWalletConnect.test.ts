/**
 * Session eligibility for post-quantum signers: an account whose signer is
 * falcon is eligible on each chain where it can sign, and reported as
 * post-quantum there.
 */
import algosdk from 'algosdk';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import { VOI_CHAIN_DATA } from './chainFixtures';

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { getSigningInfo: jest.fn() },
}));
const mockAccounts: AccountMetadata[] = [];

import { resolveProposalEligibility } from '../utils';

const getSigningInfo = Keys.getSigningInfo as jest.Mock;

const F = algosdk.encodeAddress(new Uint8Array(32).fill(31));
const S = algosdk.encodeAddress(new Uint8Array(32).fill(32));
const E = algosdk.encodeAddress(new Uint8Array(32).fill(33));

const record = (id: string, address: string, type: AccountType) =>
  ({ id, address, type }) as unknown as AccountMetadata;

beforeEach(() => {
  mockAccounts.length = 0;
  mockAccounts.push(
    record('pq', F, AccountType.FALCON),
    record('s', S, AccountType.STANDARD),
    record('e', E, AccountType.STANDARD)
  );
  getSigningInfo.mockReset();
  getSigningInfo.mockImplementation(async (address: string) =>
    address === E
      ? {
          canSign: true,
          signingAddress: E,
          isRekeyed: false,
          scheme: 'ed25519',
        }
      : {
          canSign: true,
          signingAddress: F,
          signingAccountId: 'pq',
          isRekeyed: address === S,
          scheme: 'falcon',
        }
  );
});

describe('session eligibility', () => {
  it('includes an account whose signer is post-quantum, and reports its post-quantum chains', async () => {
    const eligibility = await resolveProposalEligibility(
      [mockAccounts[0], mockAccounts[1], mockAccounts[2]],
      [VOI_CHAIN_DATA.chainId]
    );
    expect(eligibility.map((e) => e.eligibleChains)).toEqual([
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
    ]);
    expect(eligibility.map((e) => e.postQuantumChains)).toEqual([
      [VOI_CHAIN_DATA.chainId],
      [VOI_CHAIN_DATA.chainId],
      [],
    ]);
  });

  it('a post-quantum signer that cannot sign on a chain is not eligible there', async () => {
    getSigningInfo.mockImplementation(async () => ({
      canSign: false,
      signingAddress: F,
      isRekeyed: false,
      scheme: 'falcon',
    }));
    const eligibility = await resolveProposalEligibility(
      [mockAccounts[0]],
      [VOI_CHAIN_DATA.chainId]
    );
    expect(eligibility[0].eligibleChains).toEqual([]);
    expect(eligibility[0].postQuantumChains).toEqual([]);
  });
});
