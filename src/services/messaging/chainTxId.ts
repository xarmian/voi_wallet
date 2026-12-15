const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/**
 * MIMIR can hold a transaction ID encoded twice: base32 of the ID's own text,
 * 84 characters for 52. Everything else here, and the indexer, uses the ID
 * itself, so both forms must give the same one.
 */
export function chainTxId(txid: string) {
  if (typeof txid !== 'string' || txid.length !== 84) return txid;
  let text = '';
  let bits = 0;
  let held = 0;
  for (const c of txid) {
    const value = BASE32.indexOf(c);
    if (value < 0) return txid;
    held = (held << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      text += String.fromCharCode(held >> bits);
      held &= (1 << bits) - 1;
    }
  }
  return /^[A-Z2-7]{52}$/.test(text) ? text : txid;
}
