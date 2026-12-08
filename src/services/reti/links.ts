/**
 * A validator reference typed or pasted into search: a validator id, or an
 * https link whose path ends in /validators/<id>. Only the id is ever taken
 * from a link; pool ids and addresses never are.
 */
const MAX_UINT64 = (1n << 64n) - 1n;
const ID = /^[1-9][0-9]{0,19}$/;
const VALIDATOR_PATH = /\/validators\/([1-9][0-9]{0,19})\/?$/;
const MAX_INPUT_LENGTH = 512;

function toId(digits: string): bigint | null {
  if (!ID.test(digits)) return null;
  const id = BigInt(digits);
  return id >= 1n && id <= MAX_UINT64 ? id : null;
}

export function parseValidatorReference(input: string): bigint | null {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_INPUT_LENGTH) return null;
  if (/^[0-9]+$/.test(text)) return toId(text);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const match = VALIDATOR_PATH.exec(url.pathname);
  return match ? toId(match[1]) : null;
}
