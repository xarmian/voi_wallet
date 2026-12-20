// Envoi API response types based on https://api.envoi.sh documentation

import type { NameInfo, NameSearchResult } from '@/services/names/types';

export type EnvoiNameInfo = NameInfo;
export type EnvoiSearchResult = NameSearchResult;

export interface EnvoiTokenInfo {
  name: string;
  owner: string;
  metadata?: Record<string, any>;
}

export interface EnvoiApiConfig {
  baseUrl: string;
  timeout: number;
  retryAttempts: number;
  retryDelay: number;
}

export class EnvoiApiError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string
  ) {
    super(message);
    this.name = 'EnvoiApiError';
  }
}

// Cache types for managing resolved names and addresses
export interface EnvoiCacheEntry {
  data: EnvoiNameInfo | null;
  timestamp: number;
  isLoading: boolean;
}

export interface EnvoiCache {
  namesByAddress: Map<string, EnvoiCacheEntry>;
  addressesByName: Map<string, EnvoiCacheEntry>;
}
