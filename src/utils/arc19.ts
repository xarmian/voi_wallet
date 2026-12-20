import algosdk from 'algosdk';

export function parseArc19Template(url: string) {
  const match =
    /^template-ipfs:\/\/\{ipfscid:(0|1):([a-z0-9-]+):([a-z]+):([a-z0-9-]+)\}(.*)$/.exec(
      url
    );
  if (!match) return null;
  const [, version, codec, field, hash, suffix] = match;
  return { version: Number(version), codec, field, hash, suffix };
}

// A sha2-256 multihash always starts with 0x12, so it has no leading zero bytes.
function base58(bytes: number[]): string {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  let encoded = '';
  while (value > 0n) {
    encoded = alphabet[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  return encoded;
}

function base32(bytes: number[]): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let encoded = '';
  let bits = 0;
  let buffer = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += alphabet[(buffer >>> bits) & 31];
    }
  }
  if (bits) encoded += alphabet[(buffer << (5 - bits)) & 31];
  return encoded;
}

export function resolveArc19Url(
  url: string,
  reserve?: string
): string | undefined {
  const template = parseArc19Template(url);
  if (!template || !reserve) return undefined;
  const { version, codec, field, hash, suffix } = template;
  if (
    field !== 'reserve' ||
    hash !== 'sha2-256' ||
    (codec !== 'dag-pb' && codec !== 'raw') ||
    (version === 0 && codec !== 'dag-pb')
  )
    return undefined;
  let digest: Uint8Array;
  try {
    digest = algosdk.decodeAddress(reserve).publicKey;
  } catch {
    return undefined;
  }
  const multihash = [0x12, 0x20, ...digest];
  const cid =
    version === 0
      ? base58(multihash)
      : 'b' + base32([1, codec === 'raw' ? 0x55 : 0x70, ...multihash]);
  return 'ipfs://' + cid + suffix;
}
