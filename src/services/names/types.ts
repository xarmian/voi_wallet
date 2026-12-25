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

/** Shown when the name service could not be asked about a typed name. */
export const NAME_LOOKUP_FAILED_TEXT =
  "Couldn't look up this name. Check your connection and try again.";

export interface NameProvider {
  /** Null when the address has no name, and also when the lookup failed. */
  getName(address: string): Promise<NameInfo | null>;
  /** Like getName, but rejects when the lookup failed. */
  lookUpName(address: string): Promise<NameInfo | null>;
  /** An address whose lookup failed may be missing from the map. */
  getNames(addresses: string[]): Promise<Map<string, NameInfo | null>>;
  /** Null when there is no such name. Rejects when the lookup failed. */
  getAddress(name: string): Promise<NameInfo | null>;
  searchNames(pattern: string): Promise<NameSearchResult[]>;
  getAvatarUrl(address: string, fullSize?: boolean): Promise<string | null>;
  isValidNameFormat(input: string): boolean;
  /** Shown when a name typed as the recipient resolves to nothing. */
  readonly unresolvedMessage: string;
}
