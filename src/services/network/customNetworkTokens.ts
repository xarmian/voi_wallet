/**
 * Node tokens for custom networks, held in memory only (the saved copy is the
 * secure record in customNetworks.ts). They never enter a
 * NetworkConfiguration, so they never reach store state, a copied config,
 * WalletConnect chain data or a log. A wipe clears them.
 */
import { registerWipeReset } from '@/services/wipe/gate';

export interface CustomNetworkTokens {
  algod: string;
  indexer: string;
}

const NO_TOKENS: CustomNetworkTokens = Object.freeze({
  algod: '',
  indexer: '',
});
const tokens = new Map<string, CustomNetworkTokens>();

/** The tokens for a custom network; empty strings when it has none. */
export function getCustomNetworkTokens(id: string): CustomNetworkTokens {
  return tokens.get(id) ?? NO_TOKENS;
}

/** Replace every held token with `record` (id → tokens). */
export function setAllCustomNetworkTokens(
  record: Readonly<Record<string, CustomNetworkTokens>>
): void {
  tokens.clear();
  for (const [id, value] of Object.entries(record))
    tokens.set(
      id,
      Object.freeze({ algod: value.algod, indexer: value.indexer })
    );
}

export function clearCustomNetworkTokens(): void {
  tokens.clear();
}

registerWipeReset('customNetworkTokens', clearCustomNetworkTokens);
