import { WalletConnectV1PeerMeta } from './types';
import { NetworkId } from '@/types/network';
import {
  NETWORK_REGISTRY,
  VOI_V1_CHAIN_ID,
  chainIdFor,
} from '@/services/network/config';

/**
 * PeraWallet peer metadata for v1 compatibility
 * This allows our wallet to be recognized as PeraWallet by dApps
 */
export const PERA_WALLET_PEER_META: WalletConnectV1PeerMeta = {
  name: 'Pera Wallet',
  description: 'Pera Wallet: Simply the best Algorand wallet',
  url: 'https://perawallet.app',
  icons: [
    'https://algorand-app.s3.amazonaws.com/app-icons/Pera-walletconnect-128.png',
    'https://algorand-app.s3.amazonaws.com/app-icons/Pera-walletconnect-192.png',
    'https://algorand-app.s3.amazonaws.com/app-icons/Pera-walletconnect-512.png',
  ],
};

/**
 * Voi Wallet peer metadata, for sessions requested with Voi's own chain id
 */
export const VOI_WALLET_PEER_META: WalletConnectV1PeerMeta = {
  name: 'Voi Wallet',
  description: 'Mobile wallet for Voi Network and Algorand ecosystem',
  url: 'https://getvoi.app',
  icons: [
    'https://getvoi.app/android-chrome-192x192.png',
    'https://getvoi.app/android-chrome-512x512.png',
  ],
};

/**
 * Default peer metadata to use
 * Start with PeraWallet for maximum compatibility
 */
export const DEFAULT_PEER_META = PERA_WALLET_PEER_META;

/**
 * The wallet metadata a session request is answered with. A request for Voi's
 * own chain id gets the wallet's own name; any other keeps the default, also
 * when the person then picks Voi.
 */
export function v1PeerMeta(requestedChainId: number): WalletConnectV1PeerMeta {
  return requestedChainId === VOI_V1_CHAIN_ID
    ? VOI_WALLET_PEER_META
    : DEFAULT_PEER_META;
}

/**
 * The chain id that doesn't state a network: stock Algorand clients send it by
 * default, on Algorand and on Voi. A request without a chain id reads as this
 * one. For a session that stored it, it means Algorand (`resolveV1Chain`).
 */
export const UNSTATED_V1_CHAIN_ID = 4160;

/**
 * Stands in for a chain id that isn't a number. No network declares it, so the
 * request is refused as an unsupported network.
 */
export const INVALID_V1_CHAIN_ID = -1;

/**
 * The chain id of a session request, as the peer wrote it. Only a missing,
 * null or zero value reads as not stated; nothing is converted to a number.
 */
export function readV1ChainId(raw: unknown): number {
  if (raw === undefined || raw === null || raw === 0)
    return UNSTATED_V1_CHAIN_ID;
  return typeof raw === 'number' ? raw : INVALID_V1_CHAIN_ID;
}

/**
 * DR-11: resolve a WalletConnect **v1** numeric chain id to the CAIP-2 chain
 * and `NetworkId` a session is bound to.
 *
 * v1 carries a numeric chain id while every other layer of this wallet speaks
 * CAIP-2 (`getNetworkByChainId` only accepts `algorand:<hash>` strings). The
 * registry declares which ids mean which network, each id for one network
 * only. An id it doesn't declare resolves to `null` and must be rejected: the
 * network is never guessed, nor taken from the transactions.
 *
 * This reads the id a session is bound to. What a session request may be
 * connected on is `v1ProposalChains`: there, `4160` states no network and the
 * person picks one.
 */
export function resolveV1Chain(
  chainId: number | undefined | null
): { chainId: string; networkId: NetworkId } | null {
  if (chainId == null) return null;
  const cfg = NETWORK_REGISTRY.find((network) =>
    network.walletConnectV1ChainIds?.includes(chainId)
  );
  return cfg ? { chainId: chainIdFor(cfg), networkId: cfg.id } : null;
}

/**
 * The networks a session request can be connected on. A request that states no
 * network is offered every network with a v1 chain id, for the person to pick
 * from; any other id offers the one network that declares it, or none.
 */
export function v1ProposalChains(
  requestedChainId: unknown
): { chainId: string; networkId: NetworkId }[] {
  const requested = readV1ChainId(requestedChainId);
  if (requested === UNSTATED_V1_CHAIN_ID) {
    return NETWORK_REGISTRY.filter(
      (cfg) => cfg.walletConnectV1ChainIds?.length
    ).map((cfg) => ({ chainId: chainIdFor(cfg), networkId: cfg.id }));
  }
  const stated = resolveV1Chain(requested);
  return stated ? [stated] : [];
}

/**
 * The numeric chain id a session on `pickedChain` (CAIP-2) is stored and
 * answered with, or null when the request can't be connected on it. The
 * requested id is kept when it already means the picked network.
 */
export function v1SessionChainId(
  requestedChainId: number,
  pickedChain: string
): number | null {
  const picked = v1ProposalChains(requestedChainId).find(
    ({ chainId }) => chainId === pickedChain
  );
  if (!picked) return null;
  if (resolveV1Chain(requestedChainId)?.chainId === pickedChain)
    return requestedChainId;
  return (
    NETWORK_REGISTRY.find((cfg) => cfg.id === picked.networkId)
      ?.walletConnectV1ChainIds?.[0] ?? null
  );
}

/**
 * WalletConnect v1 protocol version
 */
export const WALLETCONNECT_V1_VERSION = '1';

/**
 * Session storage key — AsyncStorage prefix for the per-topic session ROUTING
 * metadata (bridge, accounts, chainId, peer info), one row per connection.
 * Never key material: the symmetric session keys live in secure storage under
 * WC_V1_SESSION_KEY_SLOT.
 */
export const WC_V1_SESSION_STORAGE_KEY = '@voiwallet:wc_v1_sessions';

/**
 * Secure-storage slot holding the v1 symmetric session keys: a list of
 * `{topic, key}`, one entry per connection.
 *
 * A single CONSTANT name, with each topic bound into the stored value rather
 * than into this key. The v1 topic comes from a link and SecureStore restricts
 * key names to alphanumerics, '.', '-' and '_', so a name made from the topic
 * could fail or collide. See `sessionKeyStore.ts`.
 */
export const WC_V1_SESSION_KEY_SLOT = 'voi_wc_v1_session_key';

/**
 * How many v1 connections the wallet keeps, the one being paired included. The
 * keys of ten fit in 2,048 bytes of secure storage.
 */
export const V1_MAX_CONNECTIONS = 10;

/** How long a pairing waits for the dApp's session request (ms). */
export const V1_PAIRING_WAIT_MS = 60_000;

/**
 * A socket may stay open in the background: on the web, and while it is held for
 * an answer. One that reads as open after this long there may be dead (ms): it
 * is replaced when the app is back in front.
 */
export const V1_REPLACE_AFTER_BACKGROUND_MS = 30_000;

/**
 * The last answer is sent once more on the return to the app, this long after
 * the socket is open (ms): what the bridge kept arrives first, and a newer
 * request in there cancels it.
 */
export const V1_REPEAT_WAIT_MS = 300;

/** How long after it was first sent an answer may be sent once more (ms). */
export const V1_REPEAT_WITHIN_MS = 5 * 60_000;

/**
 * The topic of a pairing link. It bounds what one entry adds to the key slot,
 * and at 63 characters it can't be a v2 session topic, which is 64 hex digits.
 */
export function isValidV1LinkTopic(topic: string): boolean {
  return /^[A-Za-z0-9._-]{1,63}$/.test(topic);
}

/**
 * WebSocket connection timeout (ms)
 */
export const WS_CONNECTION_TIMEOUT = 10000;

/**
 * WebSocket reconnection settings
 */
export const WS_RECONNECT_DELAY = 1000;
export const WS_MAX_RECONNECT_ATTEMPTS = 5;

/**
 * How long the subscribes of a socket that takes over are given to reach the
 * bridge before the old one is closed (ms)
 */
export const WS_SUBSCRIBE_WAIT = 100;
