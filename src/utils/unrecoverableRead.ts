/**
 * Errors that mean the ROW ITSELF is larger than the transport can carry, so no
 * number of retries will ever return it: Android's SQLite blob/CursorWindow
 * size refusal. WalletConnect deletes such a message record; chat history goes
 * on without such an old row and leaves it where it is.
 *
 * Deliberately NARROW. Symptoms that merely CO-OCCUR with an oversized row —
 * "Couldn't read row 0, col 0 from CursorWindow", a failed cursor window
 * allocation — also occur under plain memory pressure, so they are excluded:
 * matching them would let a transient blip destroy WalletConnect's
 * de-duplication state, or hide a chat history. Everything unmatched leaves the
 * key untouched, to be read again later.
 *
 * There is no typed error to match on here — `AsyncStorage` surfaces the native
 * message as a plain `Error` — so text is the only available signal.
 */
const UNRECOVERABLE_READ_ERROR = /row too big|blobtoobig/i;

export function isUnrecoverableReadError(error: unknown): boolean {
  const text =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error ?? '');
  return UNRECOVERABLE_READ_ERROR.test(text);
}
