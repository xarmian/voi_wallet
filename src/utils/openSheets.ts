/**
 * The bottom sheets that are open. They draw above every screen and above the
 * WalletConnect review, so whatever a link opens would sit behind them.
 */
const closers = new Set<() => void>();

/** An open sheet adds its close here, and removes it once it has closed. */
export function addOpenSheet(close: () => void): () => void {
  closers.add(close);
  return () => {
    closers.delete(close);
  };
}

/**
 * Closes the open sheets, for a link or notification tap. Every sheet is a
 * picker: at most a search text is lost.
 */
export function closeSheets(): void {
  [...closers].forEach((close) => close());
}
