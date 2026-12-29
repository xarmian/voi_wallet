/** What an asset freeze transaction does to the affected account's holding. */
export function freezeAction(frozen: boolean): 'Freeze' | 'Unfreeze' {
  return frozen ? 'Freeze' : 'Unfreeze';
}
