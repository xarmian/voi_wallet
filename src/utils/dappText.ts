// Sanitizers for text chosen by someone outside the wallet (a dApp, a token
// creator). Kept free of imports so services and light components can use
// them without pulling in the rest of signingSummary's dependencies.

// Control characters, line/paragraph separators, bidi embeddings/overrides/
// isolates, and the bidi marks (LRM/RLM, ALM) that can also reorder a
// dApp-chosen name become spaces.
const TO_SPACE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

// The rest of Unicode's default-ignorable code points (zero-width characters,
// soft hyphen, fillers, variation selectors, invisible operators, tags), which
// render as nothing and can hide text or split a lookalike, are removed. The
// supplementary ranges are written as surrogate pairs, so no `u` flag is needed.
const REMOVED = new RegExp(
  [
    '[\\u00ad\\u034f\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b-\\u200d',
    '\\u2060-\\u2065\\u206a-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0',
    '\\ufff0-\\ufff8]',
    '|\\ud82f[\\udca0-\\udca3]', // U+1BCA0-1BCA3 shorthand format controls
    '|\\ud834[\\udd73-\\udd7a]', // U+1D173-1D17A musical format controls
    '|[\\udb40-\\udb43][\\udc00-\\udfff]', // U+E0000-E0FFF tags, selectors
  ].join(''),
  'g'
);

// Full length: for text that must not be cut, such as a URL. A value that is
// not a string (a malformed dApp payload) reads as empty.
export function stripDappText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(TO_SPACE, ' ').replace(REMOVED, '').trim();
}

// The same, cut to 60 characters, for a dApp-chosen name or label.
export function safeDappText(value: unknown): string {
  return stripDappText(value).slice(0, 60);
}

const UNKNOWN_WEBSITE = 'Unknown website';
const HOST_MAX = 60;

// The hostname of the URL a dApp names. React Native's URL parser accepts
// nearly any text as a host, so one with characters no web address has reads
// as unknown. A long one keeps its end, the part that says whose site it is.
export function dappHost(dapp?: { url?: string }): string {
  let host: string;
  try {
    host = stripDappText(new URL(dapp?.url ?? '').hostname);
  } catch {
    return UNKNOWN_WEBSITE;
  }
  if (!/^[a-z0-9._:[\]-]+$/i.test(host)) return UNKNOWN_WEBSITE;
  return host.length > HOST_MAX ? `…${host.slice(1 - HOST_MAX)}` : host;
}

// Curly quotes mark the wallet's own private labels on screen, so text that
// others choose shows straight quotes instead.
export function plainQuotes(text: string) {
  return text.replace(/[\u201C\u201D]/g, '"');
}
