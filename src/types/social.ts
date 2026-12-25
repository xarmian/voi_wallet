import { NAME_LOOKUP_FAILED_TEXT } from '@/services/names/types';
import type { NetworkId } from './network';

export interface FriendNetworkName {
  name: string;
  avatar?: string;
  checkedAt: number;
}

export interface Friend {
  id: string; // Primary key
  envoiName?: string; // Name on the Envoi network only
  // Names from other services belong to the network that verified them.
  networkNames?: Partial<Record<NetworkId, FriendNetworkName>>;
  nickname?: string; // Private, included in encrypted backups like notes
  address: string; // Saved address used for chats, payments and groups
  nameAddress?: string; // Current Envoi address, set only when it differs from the saved address
  dismissedNameAddress?: string; // Envoi address dismissed until the name moves again
  avatar?: string; // Cached from Envoi metadata
  bio?: string; // Cached from Envoi metadata
  socialLinks?: Record<string, string>; // Cached from Envoi metadata
  addedAt: number; // Timestamp when friend was added
  isFavorite: boolean; // Star/favorite status
  lastInteraction?: number; // Last transaction timestamp
  notes?: string; // Optional private notes about this friend
  profileLastUpdated: number; // Cache timestamp for profile data
}

export interface FriendTransaction {
  friendEnvoiName: string; // Envoi name of the friend
  transactionId: string; // Transaction ID
  type: 'sent' | 'received'; // Direction relative to user
  amount: bigint; // Transaction amount
  assetId: number; // 0 for native token, otherwise ASA ID
  assetSymbol: string; // VOI, ALGO, or asset symbol
  timestamp: number; // Transaction timestamp
  note?: string; // Transaction note/memo
}

export interface CachedProfile {
  address: string;
  avatar?: string;
  bio?: string;
  socialLinks?: Record<string, string>;
  cachedAt: number;
}

// Error types
export class FriendError extends Error {
  constructor(
    message: string,
    public code: string
  ) {
    super(message);
    this.name = 'FriendError';
  }
}

export class FriendAlreadyExistsError extends FriendError {
  constructor(label: string) {
    super(`${label} is already in your friends`, 'FRIEND_ALREADY_EXISTS');
  }
}

export class InvalidAddressError extends FriendError {
  constructor() {
    super('Enter a valid address.', 'INVALID_ADDRESS');
  }
}

export class InvalidNicknameError extends FriendError {
  constructor(message: string) {
    super(message, 'INVALID_NICKNAME');
  }
}

export class FriendNotFoundError extends FriendError {
  constructor(id: string) {
    super(`Friend "${id}" not found`, 'FRIEND_NOT_FOUND');
  }
}

export class InvalidEnvoiNameError extends FriendError {
  constructor(name: string) {
    super(`Invalid or unresolved name "${name}"`, 'INVALID_ENVOI_NAME');
  }
}

export class NameLookupFailedError extends FriendError {
  constructor() {
    super(NAME_LOOKUP_FAILED_TEXT, 'NAME_LOOKUP_FAILED');
  }
}

export class FriendStorageError extends FriendError {
  constructor(message: string = 'Failed to access friend storage') {
    super(message, 'FRIEND_STORAGE_ERROR');
  }
}
