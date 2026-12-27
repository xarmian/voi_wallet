// Block-explorer URL builder tests. Assertions are SPECIFICATION-based: every
// expected URL is hand-written from each explorer's documented/verified URL
// scheme, not read back from the implementation, so a regression fails the test.
//
// Verified live URL schemes (2026-07):
//   Voi explorer (https://block.voi.network/explorer):
//     tx -> /transaction/
//   allo.info (https://allo.info):
//     tx -> /tx/
//
// The default (no networkId) branch uses the legacy Voi base URL, which equals
// the VOI_MAINNET blockExplorerUrl, so it shares the Voi expectations.

import { NetworkId } from '@/types/network';
import { getTransactionUrl, getBlockExplorerUrl } from '../blockExplorer';

const VOI_BASE = 'https://block.voi.network/explorer';
const ALLO_BASE = 'https://allo.info';

const TX_ID = 'ABCDEF1234567890';

describe('blockExplorer URL builders', () => {
  describe('getTransactionUrl', () => {
    it('builds a Voi explorer /transaction/ URL for VOI_MAINNET', () => {
      expect(getTransactionUrl(TX_ID, NetworkId.VOI_MAINNET)).toBe(
        `${VOI_BASE}/transaction/${TX_ID}`
      );
    });

    it('builds an allo.info /tx/ URL for ALGORAND_MAINNET', () => {
      expect(getTransactionUrl(TX_ID, NetworkId.ALGORAND_MAINNET)).toBe(
        `${ALLO_BASE}/tx/${TX_ID}`
      );
    });

    it('defaults to the Voi explorer /transaction/ URL when no network is given', () => {
      expect(getTransactionUrl(TX_ID)).toBe(`${VOI_BASE}/transaction/${TX_ID}`);
    });
  });

  describe('getBlockExplorerUrl', () => {
    it('returns the Voi explorer base URL for VOI_MAINNET', () => {
      expect(getBlockExplorerUrl(NetworkId.VOI_MAINNET)).toBe(VOI_BASE);
    });

    it('returns the allo.info base URL for ALGORAND_MAINNET', () => {
      expect(getBlockExplorerUrl(NetworkId.ALGORAND_MAINNET)).toBe(ALLO_BASE);
    });
  });
});
