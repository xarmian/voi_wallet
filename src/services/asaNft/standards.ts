import { Buffer } from 'buffer';
import { ASA_NFT, NFT_CONSTANTS } from '@/constants/nft';
import { normalizeAssetImageUrl } from '@/utils/assetImages';
import { safeDappText, stripDappText } from '@/utils/dappText';

type Properties = Record<string, string | number | boolean>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('https://'))
    return undefined;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? value : undefined;
  } catch {
    return undefined;
  }
}

export function primitiveProperties(value: unknown): Properties | undefined {
  if (!isRecord(value)) return undefined;
  const entries: [string, string | number | boolean][] = [];
  for (const [rawKey, item] of Object.entries(value)) {
    const key = safeDappText(rawKey);
    if (!key) continue;
    if (typeof item === 'string') entries.push([key, stripDappText(item)]);
    else if (
      typeof item === 'boolean' ||
      (typeof item === 'number' && Number.isFinite(item))
    )
      entries.push([key, item]);
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function isArc3(name: string | undefined, url: string): boolean {
  return name === 'arc3' || !!name?.endsWith('@arc3') || url.endsWith('#arc3');
}

export function substituteId(uri: string, id: number): string {
  return uri.replace(/\{id\}/g, String(id));
}

export function plainImageUrl(url: string): string | undefined {
  return /#[vaph]$/.test(url) ? undefined : normalizeAssetImageUrl(url);
}

function arc3Image(value: unknown, metadataUrl: string, id: number) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const uri = substituteId(value.trim(), id);
  try {
    return normalizeAssetImageUrl(
      uri.startsWith('ipfs://') ? uri : new URL(uri, metadataUrl).toString()
    );
  } catch {
    return undefined;
  }
}

export function parseArc3(value: unknown, metadataUrl: string, id: number) {
  if (
    !isRecord(value) ||
    Buffer.byteLength(JSON.stringify(value)) > NFT_CONSTANTS.MAX_METADATA_SIZE
  )
    return null;
  return {
    name: stripDappText(value.name) || undefined,
    description: stripDappText(value.description) || undefined,
    image: arc3Image(value.image, metadataUrl, id),
    image_integrity:
      typeof value.image_integrity === 'string'
        ? value.image_integrity
        : undefined,
    image_mimetype:
      typeof value.image_mimetype === 'string'
        ? value.image_mimetype
        : undefined,
    properties: primitiveProperties(value.properties),
  };
}

export interface ConfigTransaction {
  round: number;
  intraRoundOffset: number;
  note?: string;
}

export interface Arc69Metadata {
  description?: string;
  externalUrl?: string;
  properties?: Properties;
}

function parseNote(note: string): Arc69Metadata | null {
  if (
    note.length > 4 * Math.ceil(ASA_NFT.MAX_NOTE_BYTES / 3) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(note)
  )
    return null;
  try {
    const bytes = Buffer.from(note, 'base64');
    if (bytes.length > ASA_NFT.MAX_NOTE_BYTES) return null;
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!isRecord(value) || value.standard !== 'arc69') return null;
    let properties = value.properties;
    if (properties === undefined && Array.isArray(value.attributes)) {
      properties = Object.fromEntries(
        value.attributes.flatMap((item) =>
          isRecord(item) && typeof item.trait_type === 'string'
            ? [[item.trait_type, item.value]]
            : []
        )
      );
    }
    return {
      description: stripDappText(value.description) || undefined,
      externalUrl: httpsUrl(value.external_url),
      properties: primitiveProperties(properties),
    };
  } catch {
    return null;
  }
}

export function latestArc69(
  transactions: ConfigTransaction[]
): Arc69Metadata | null {
  let latest: ConfigTransaction | undefined;
  let result: Arc69Metadata | null = null;
  for (const tx of transactions) {
    if (
      !tx.note ||
      (latest &&
        (tx.round < latest.round ||
          (tx.round === latest.round &&
            tx.intraRoundOffset <= latest.intraRoundOffset)))
    )
      continue;
    const parsed = parseNote(tx.note);
    if (parsed) {
      latest = tx;
      result = parsed;
    }
  }
  return result;
}
