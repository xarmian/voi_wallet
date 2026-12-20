import { Buffer } from 'buffer';
import { NFT_CONSTANTS } from '@/constants/nft';

type DocumentResult =
  | { kind: 'json'; value: Record<string, unknown> }
  | { kind: 'media'; contentType: string };

export async function fetchMetadataDocument(
  url: string,
  ms: number = NFT_CONSTANTS.REQUEST_TIMEOUT
): Promise<DocumentResult> {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password)
    throw new Error('Expected an HTTPS metadata URL without credentials');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function read(): Promise<DocumentResult> {
    const response = await fetch(url, {
      signal: controller.signal,
      credentials: 'omit',
    });
    if (!response.ok) throw new Error('Metadata unavailable');
    // Media is identified from its headers and never read, so the metadata
    // size cap applies only to bodies that are read.
    const contentType =
      response.headers.get('content-type')?.toLowerCase() ?? '';
    if (/^(image|video|audio)\//.test(contentType))
      return { kind: 'media', contentType };
    if (
      Number(response.headers.get('content-length')) >
      NFT_CONSTANTS.MAX_METADATA_SIZE
    )
      throw new Error('Metadata too large');
    const text = await response.text();
    if (Buffer.byteLength(text) > NFT_CONSTANTS.MAX_METADATA_SIZE)
      throw new Error('Metadata too large');
    try {
      const value = JSON.parse(text);
      if (value !== null && typeof value === 'object' && !Array.isArray(value))
        return { kind: 'json', value };
    } catch {
      // A template can also point directly to untyped media.
    }
    return { kind: 'media', contentType };
  }
  try {
    // Some native body readers never settle after an abort.
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('Metadata request timed out');
          error.name = 'AbortError';
          reject(error);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
