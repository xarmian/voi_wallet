export interface NameInfo {
  name: string;
  address: string;
  avatar?: string;
  bio?: string;
  socialLinks?: Record<string, string>;
}

export interface NameSearchResult {
  name: string;
  address: string;
  avatar?: string;
}

export interface NameProvider {
  getName(address: string): Promise<NameInfo | null>;
  /** An address whose lookup failed may be missing from the map. */
  getNames(addresses: string[]): Promise<Map<string, NameInfo | null>>;
  getAddress(name: string): Promise<NameInfo | null>;
  searchNames(pattern: string): Promise<NameSearchResult[]>;
  getAvatarUrl(address: string, fullSize?: boolean): Promise<string | null>;
  isValidNameFormat(input: string): boolean;
  /** Shown when a name typed as the recipient resolves to nothing. */
  readonly unresolvedMessage: string;
}
