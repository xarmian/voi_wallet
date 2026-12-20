import algosdk from 'algosdk';
import { canonicalAddress } from '@/utils/canonicalAddress';
import {
  getActiveNameProvider,
  getNameProvider,
  type NameInfo,
} from '@/services/names';
import { getActiveNetworkId } from '@/services/network/activeNetwork';
import type { NetworkId } from '@/types/network';

// Cache for formatted address results to maintain stable references
const formatCache = new Map<
  string,
  {
    address: string;
    nameInfo: NameInfo | null;
    result: FormattedAddress;
  }
>();

export interface FormattedAddress {
  displayText: string;
  fullAddress: string;
  envoiName?: string;
  hasName: boolean;
}

/**
 * Format an address with its name if available
 * Returns a stable object reference to prevent React re-renders
 */
export const formatAddressWithName = async (
  address: string,
  options: {
    showFullAddress?: boolean;
    prefixLength?: number;
    suffixLength?: number;
  } = {}
): Promise<FormattedAddress> => {
  const {
    showFullAddress = false,
    prefixLength = 6,
    suffixLength = 4,
  } = options;

  // Validate address first
  if (!address || !algosdk.isValidAddress(address)) {
    return {
      displayText: address || 'Invalid Address',
      fullAddress: address || '',
      hasName: false,
    };
  }

  const nameInfo = (await getActiveNameProvider()?.getName(address)) ?? null;

  // Check cache for stable reference
  const cacheKey = `${address}-${showFullAddress}-${prefixLength}-${suffixLength}`;
  const cached = formatCache.get(cacheKey);
  if (cached && cached.address === address && cached.nameInfo === nameInfo) {
    return cached.result;
  }

  // Create formatted address result
  let displayText: string;

  if (nameInfo?.name) {
    // Show name if available
    displayText = nameInfo.name;
  } else if (showFullAddress) {
    // Show full address if requested
    displayText = address;
  } else {
    // Show shortened address
    displayText = `${address.slice(0, prefixLength)}...${address.slice(-suffixLength)}`;
  }

  const result: FormattedAddress = Object.freeze({
    displayText,
    fullAddress: address,
    envoiName: nameInfo?.name,
    hasName: Boolean(nameInfo?.name),
  });

  // Cache the result
  formatCache.set(cacheKey, { address, nameInfo, result });

  return result;
};

/**
 * Synchronous version that only uses cached data
 * Useful for components that need immediate results
 */
export const formatAddressSync = (
  address: string,
  nameInfo: NameInfo | null = null,
  options: {
    showFullAddress?: boolean;
    prefixLength?: number;
    suffixLength?: number;
  } = {}
): FormattedAddress => {
  const {
    showFullAddress = false,
    prefixLength = 6,
    suffixLength = 4,
  } = options;

  // Validate address first
  if (!address || !algosdk.isValidAddress(address)) {
    return {
      displayText: address || 'Invalid Address',
      fullAddress: address || '',
      hasName: false,
    };
  }

  let displayText: string;

  if (nameInfo?.name) {
    displayText = nameInfo.name;
  } else if (showFullAddress) {
    displayText = address;
  } else {
    displayText = `${address.slice(0, prefixLength)}...${address.slice(-suffixLength)}`;
  }

  return {
    displayText,
    fullAddress: address,
    envoiName: nameInfo?.name,
    hasName: Boolean(nameInfo?.name),
  };
};

/**
 * Legacy function to maintain backward compatibility
 * Just formats the address without name lookup
 */
export const formatAddress = (
  address: string,
  prefixLength = 6,
  suffixLength = 4
): string => {
  if (!address || !algosdk.isValidAddress(address)) {
    return address || 'Invalid Address';
  }
  return `${address.slice(0, prefixLength)}...${address.slice(-suffixLength)}`;
};

/**
 * Resolve an input that could be either an address or a name
 * Returns the resolved address or null if invalid. Names resolve on
 * `networkId` (the active network unless given).
 */
export const resolveAddressOrName = async (
  input: string,
  networkId: NetworkId = getActiveNetworkId()
): Promise<string | null> => {
  if (!input?.trim()) {
    return null;
  }

  const trimmed = input.trim();

  const address = canonicalAddress(trimmed);
  if (address) return address;

  const provider = getNameProvider(networkId);
  if (!provider?.isValidNameFormat(trimmed)) return null;
  const resolved = (await provider.getAddress(trimmed))?.address;
  return resolved ? canonicalAddress(resolved) : null;
};

/** Check whether the network's name service recognizes the input format. */
export const isLikelyEnvoiName = (
  input: string,
  networkId: NetworkId = getActiveNetworkId()
): boolean => {
  if (!input?.trim()) {
    return false;
  }

  const trimmed = input.trim();
  if (algosdk.isValidAddress(trimmed)) return false;
  return getNameProvider(networkId)?.isValidNameFormat(trimmed) ?? false;
};

/**
 * Clear expired entries from the format cache
 */
export const clearFormatCache = (): void => {
  formatCache.clear();
};
