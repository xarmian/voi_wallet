import type { AssetVerificationTier } from './wallet';

export type AsaNftStandard = 'arc3' | 'arc19' | 'arc69';
export interface AsaNftInfo {
  assetId: number;
  unitName?: string;
  total: string;
  standards: AsaNftStandard[];
  creator: string;
  frozen: boolean;
  source: 'pera' | 'chain';
  verificationTier?: AssetVerificationTier;
}

export interface NFTMetadata {
  name: string;
  description?: string;
  image?: string;
  image_integrity?: string;
  image_mimetype?: string;
  properties?: Record<string, any>;
  royalties?: string;
}

export interface ARC72Token {
  contractId: number;
  tokenId: string;
  owner: string;
  metadataURI: string;
  metadata: string; // JSON string that needs to be parsed
  approved: string;
  'mint-round': number;
  isBurned: boolean;
}

export interface NFTToken {
  contractId: number;
  tokenId: string;
  owner: string;
  metadataURI: string;
  metadata: NFTMetadata;
  approved: string;
  mintRound: number;
  isBurned: boolean;
  imageUrl?: string;
  thumbnailUrl?: string;
  asa?: AsaNftInfo;
  networkId?: string; // NFTService sets this to the requested network.
}

export interface NFTIndexerResponse {
  currentRound: number;
  tokens: ARC72Token[];
  'next-token'?: string;
}

export interface NFTCollectionResponse {
  currentRound: number;
  tokens: NFTToken[];
  /** Set when some held assets couldn't be looked up, so NFTs may be missing. */
  incomplete?: true;
  nextToken?: string;
}

export interface ARC72Collection {
  contractId: number;
  // The indexer can return no name; anything but a string is normalized to null.
  name: string | null;
  totalSupply: number;
  mintRound: number;
  blacklisted: boolean;
  creator: string;
  imageUrl?: string;
  deleted: number;
  globalState: any[];
  uniqueOwners: number;
  burnedSupply: number;
  verified: number;
  metadata?: string;
  firstToken?: {
    tokenId: string;
    metadata: string;
    owner: string;
    approved: string | null;
    mintRound: number;
  };
}

export interface NFTCollectionsIndexerResponse {
  'current-round': number;
  'total-count': number;
  'next-token'?: string;
  collections: ARC72Collection[];
}

export interface NFTCollectionsResponse {
  currentRound: number;
  totalCount: number;
  nextToken?: string;
  collections: ARC72Collection[];
}
