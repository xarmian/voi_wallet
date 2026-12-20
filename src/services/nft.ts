import {
  NFTIndexerResponse,
  NFTCollectionResponse,
  NFTToken,
  ARC72Token,
  NFTMetadata,
  NFTCollectionsIndexerResponse,
  NFTCollectionsResponse,
} from '@/types/nft';
import { NFT_CONSTANTS, NFT_ERROR_MESSAGES } from '@/constants/nft';
import { fetchOwnedAsaNfts, fetchArc69Metadata } from '@/services/asaNft';
import { networkCapability } from '@/services/network/config';
import type { NetworkId } from '@/types/network';
import { fetchBuffered, BufferedResponse } from '@/utils/fetchBuffered';
import { safeDappText, stripDappText } from '@/utils/dappText';

// A property value from token metadata as text. Metadata is parsed JSON, so a
// value can be an object whose `toString` is not a function, which makes
// String() throw; such a value reads as empty instead.
function propertyText(value: unknown): string {
  try {
    return String(value);
  } catch {
    return '';
  }
}

function nftIndexerUrl(networkId: NetworkId): string {
  const nfts = networkCapability(networkId, 'nfts');
  const url = nfts?.provider === 'arc72' ? nfts.arc72IndexerUrl : undefined;
  if (url === undefined) {
    throw new Error('NFTs are not available on this network');
  }
  return url;
}

export class NFTService {
  /**
   * Validate Algorand address format
   */
  private static validateAlgorandAddress(address: string): void {
    if (!address || typeof address !== 'string') {
      throw new Error(NFT_ERROR_MESSAGES.INVALID_ADDRESS);
    }

    if (address.length !== NFT_CONSTANTS.ALGORAND_ADDRESS_LENGTH) {
      throw new Error(NFT_ERROR_MESSAGES.INVALID_ADDRESS);
    }

    if (!/^[A-Z2-7]+$/.test(address)) {
      throw new Error(NFT_ERROR_MESSAGES.INVALID_ADDRESS);
    }
  }

  /**
   * Create a fetch request with timeout protection
   */
  private static async fetchWithTimeout(
    url: string
  ): Promise<BufferedResponse> {
    try {
      // TASK-440 #9: the deadline covers the body read too.
      return await fetchBuffered(
        url,
        {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
        },
        NFT_CONSTANTS.REQUEST_TIMEOUT
      );
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(NFT_ERROR_MESSAGES.NETWORK_TIMEOUT);
      }
      throw error;
    }
  }

  /**
   * Fetch NFTs owned by a specific address
   */
  static async fetchUserNFTs(
    ownerAddress: string,
    networkId: NetworkId
  ): Promise<NFTCollectionResponse> {
    // Validate the address before making the request
    this.validateAlgorandAddress(ownerAddress);
    if (networkCapability(networkId, 'nfts')?.provider === 'asa')
      return fetchOwnedAsaNfts(ownerAddress, networkId);
    const baseUrl = nftIndexerUrl(networkId);

    try {
      const url = `${baseUrl}/tokens?owner=${ownerAddress}`;
      const response = await this.fetchWithTimeout(url);

      if (!response.ok) {
        throw new Error(
          `Failed to fetch NFTs: ${response.status} ${response.statusText}`
        );
      }

      const data: NFTIndexerResponse = await response.json();

      // Transform and parse the NFT data
      const transformedTokens = data.tokens.map((token) =>
        this.transformARC72Token(token, networkId)
      );

      return {
        currentRound: data.currentRound,
        tokens: transformedTokens,
        nextToken: data['next-token'],
      };
    } catch (error) {
      console.error('Error fetching NFTs:', error);
      throw error;
    }
  }

  static async fetchAsaNoteMetadata(nft: NFTToken) {
    return nft.asa && nft.networkId
      ? fetchArc69Metadata(nft.networkId, nft.asa.assetId)
      : null;
  }

  /**
   * Safely parse and validate JSON metadata
   */
  private static parseMetadata(
    metadataString: string,
    tokenId: string
  ): NFTMetadata {
    // Check size limit to prevent DoS attacks
    if (metadataString.length > NFT_CONSTANTS.MAX_METADATA_SIZE) {
      console.warn(`Metadata too large for token ${tokenId}`);
      return { name: `Token #${tokenId}` };
    }

    try {
      const parsed = JSON.parse(metadataString);

      // Validate structure
      if (typeof parsed !== 'object' || parsed === null) {
        throw new Error(NFT_ERROR_MESSAGES.INVALID_METADATA_STRUCTURE);
      }

      // Ensure required fields have safe defaults. The name and description
      // are chosen by the token creator, so control, bidi and invisible
      // characters are stripped before anything renders them.
      return {
        name: stripDappText(parsed.name) || `Token #${tokenId}`,
        description: stripDappText(parsed.description) || undefined,
        image: typeof parsed.image === 'string' ? parsed.image : undefined,
        image_integrity:
          typeof parsed.image_integrity === 'string'
            ? parsed.image_integrity
            : undefined,
        image_mimetype:
          typeof parsed.image_mimetype === 'string'
            ? parsed.image_mimetype
            : undefined,
        properties:
          parsed.properties && typeof parsed.properties === 'object'
            ? parsed.properties
            : undefined,
        royalties:
          typeof parsed.royalties === 'string' ? parsed.royalties : undefined,
      };
    } catch (error) {
      console.warn(`Failed to parse metadata for token ${tokenId}:`, error);
      return { name: `Token #${tokenId}` };
    }
  }

  /**
   * Transform ARC72Token to NFTToken with parsed metadata
   */
  private static transformARC72Token(
    token: ARC72Token,
    networkId: NetworkId
  ): NFTToken {
    const parsedMetadata = token.metadata
      ? this.parseMetadata(token.metadata, token.tokenId)
      : { name: `Token #${token.tokenId}` };

    // Extract and validate image URL from metadata
    const imageUrl = this.validateImageUrl(parsedMetadata.image);

    return {
      networkId,
      contractId: token.contractId,
      tokenId: token.tokenId,
      owner: token.owner,
      metadataURI: token.metadataURI,
      metadata: parsedMetadata,
      approved: token.approved,
      mintRound: token['mint-round'],
      isBurned: token.isBurned,
      imageUrl,
    };
  }

  /**
   * Get display name for an NFT
   */
  static getDisplayName(nft: NFTToken): string {
    return safeDappText(nft.metadata.name) || `Token #${nft.tokenId}`;
  }

  /**
   * Get contract identifier string
   */
  static getContractIdentifier(nft: NFTToken): string {
    if (nft.asa) return 'ASA ' + nft.asa.assetId;
    return `${nft.contractId}:${nft.tokenId}`;
  }

  /**
   * Validate and sanitize image URL
   */
  private static validateImageUrl(imageUrl?: string): string | undefined {
    if (!imageUrl || typeof imageUrl !== 'string') {
      return undefined;
    }

    try {
      const url = new URL(imageUrl);
      // Only allow HTTP/HTTPS protocols
      if (!['http:', 'https:'].includes(url.protocol)) {
        return undefined;
      }
      // Ensure hostname exists
      if (!url.hostname || url.hostname.length === 0) {
        return undefined;
      }
      return imageUrl;
    } catch {
      return undefined;
    }
  }

  /**
   * Check if NFT has a valid image
   */
  static hasValidImage(nft: NFTToken): boolean {
    return !!(nft.imageUrl && this.validateImageUrl(nft.imageUrl));
  }

  /**
   * Format properties for display. Keys and values are creator-chosen, so they
   * are shown as safe text; a property whose key is only invisible characters
   * is left out.
   */
  static formatProperties(nft: NFTToken): { key: string; value: string }[] {
    if (!nft.metadata.properties) {
      return [];
    }

    return Object.entries(nft.metadata.properties).flatMap(
      ([rawKey, value]) => {
        const key = safeDappText(rawKey);
        if (!key) return [];
        return [
          {
            key: key.charAt(0).toUpperCase() + key.slice(1),
            value: stripDappText(propertyText(value)),
          },
        ];
      }
    );
  }

  /**
   * Fetch NFT collections with optional filtering
   */
  static async fetchCollections(
    networkId: NetworkId,
    params?: {
      contractId?: string;
      name?: string;
      verified?: boolean;
      blacklisted?: boolean;
      creator?: string;
      limit?: number;
      nextToken?: string;
    }
  ): Promise<NFTCollectionsResponse> {
    const baseUrl = nftIndexerUrl(networkId);
    try {
      // Build query parameters
      const queryParams = new URLSearchParams();

      if (params?.contractId)
        queryParams.append('contractId', params.contractId);
      if (params?.name) queryParams.append('name', params.name);
      if (params?.verified !== undefined)
        queryParams.append('verified', params.verified ? '1' : '0');
      if (params?.blacklisted !== undefined)
        queryParams.append('blacklisted', params.blacklisted.toString());
      if (params?.creator) queryParams.append('creator', params.creator);
      if (params?.limit) queryParams.append('limit', params.limit.toString());
      if (params?.nextToken) queryParams.append('next-token', params.nextToken);

      // Default to verified collections and filter out blacklisted
      /*if (params?.verified === undefined) {
        queryParams.append('verified', '1');
      }*/
      if (params?.blacklisted === undefined) {
        queryParams.append('blacklisted', 'false');
      }

      const url = `${baseUrl}/collections${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
      const response = await this.fetchWithTimeout(url);

      if (!response.ok) {
        throw new Error(
          `Failed to fetch collections: ${response.status} ${response.statusText}`
        );
      }

      const data: NFTCollectionsIndexerResponse = await response.json();

      return {
        currentRound: data['current-round'],
        totalCount: data['total-count'],
        nextToken: data['next-token'],
        // Collection names are creator-chosen too. A missing or non-string
        // name becomes null, which callers filter on.
        collections: data.collections.map((collection) => ({
          ...collection,
          name:
            typeof collection.name === 'string'
              ? stripDappText(collection.name)
              : null,
        })),
      };
    } catch (error) {
      console.error('Error fetching collections:', error);
      throw error;
    }
  }

  /**
   * Fetch tokens from a specific collection
   */
  static async fetchTokensByCollection(
    networkId: NetworkId,
    contractId: number,
    params?: {
      limit?: number;
      nextToken?: string;
    }
  ): Promise<NFTCollectionResponse> {
    const baseUrl = nftIndexerUrl(networkId);
    try {
      // Build query parameters
      const queryParams = new URLSearchParams();
      queryParams.append('contractId', contractId.toString());

      if (params?.limit) queryParams.append('limit', params.limit.toString());
      if (params?.nextToken) queryParams.append('next-token', params.nextToken);

      const url = `${baseUrl}/tokens?${queryParams.toString()}`;
      const response = await this.fetchWithTimeout(url);

      if (!response.ok) {
        throw new Error(
          `Failed to fetch collection tokens: ${response.status} ${response.statusText}`
        );
      }

      const data: NFTIndexerResponse = await response.json();

      // Transform and parse the NFT data
      const transformedTokens = data.tokens.map((token) =>
        this.transformARC72Token(token, networkId)
      );

      return {
        currentRound: data.currentRound,
        tokens: transformedTokens,
        nextToken: data['next-token'],
      };
    } catch (error) {
      console.error('Error fetching collection tokens:', error);
      throw error;
    }
  }

  /**
   * Create an ownership map for quick lookup
   */
  static createOwnershipMap(tokens: NFTToken[]): Set<string> {
    return new Set(
      tokens.map((token) => `${token.contractId}-${token.tokenId}`)
    );
  }

  /**
   * Check if a token is owned based on ownership map
   */
  static isTokenOwned(
    contractId: number,
    tokenId: string,
    ownershipMap: Set<string>
  ): boolean {
    return ownershipMap.has(`${contractId}-${tokenId}`);
  }
}
