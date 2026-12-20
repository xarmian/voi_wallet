export const NFT_CONSTANTS = {
  ALGORAND_ADDRESS_LENGTH: 58,
  MAX_METADATA_SIZE: 50000, // 50KB limit for metadata JSON
  REQUEST_TIMEOUT: 10000, // 10 seconds
  MAX_IMAGE_CACHE_SIZE: 100, // Maximum number of images to track errors for
} as const;

export const NFT_ERROR_MESSAGES = {
  INVALID_ADDRESS: 'Invalid wallet address format',
  NETWORK_TIMEOUT: 'Request timeout: NFT fetch took too long',
  METADATA_TOO_LARGE: 'NFT metadata is too large to process',
  INVALID_METADATA_STRUCTURE: 'Invalid NFT metadata structure',
  FETCH_FAILED: 'Failed to fetch NFTs. Please try again.',
} as const;

export const ASA_NFT = {
  MAX_TOTAL: 1000n,
  PARAMS_CONCURRENCY: 4,
  METADATA_CONCURRENCY: 4,
  NOTE_CONCURRENCY: 1,
  BUDGET_MS: 20_000,
  RESOLVED_TTL_MS: 60 * 60_000,
  RETRY_DELAY_MS: 30_000,
  NOTE_PAGE_LIMIT: 50,
  MAX_NOTE_PAGES: 3,
  MAX_NOTE_BYTES: 1024,
} as const;
