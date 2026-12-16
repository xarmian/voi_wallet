import { LedgerAccountError } from '@/types/wallet';
const DERIVATION_BASE_PATH = "m/44'/283'";
export const MAX_DERIVATION_INDEX = 2147483647;

export function getDerivationPath(index: number): string {
  if (!Number.isInteger(index) || index < 0) {
    throw new LedgerAccountError(
      'Derivation index must be a non-negative integer',
      'LEDGER_INVALID_DERIVATION_INDEX'
    );
  }
  if (index > MAX_DERIVATION_INDEX) {
    throw new LedgerAccountError(
      `Derivation index exceeds maximum of ${MAX_DERIVATION_INDEX}`,
      'LEDGER_INVALID_DERIVATION_INDEX'
    );
  }
  return `${DERIVATION_BASE_PATH}/${index}'/0/0`;
}
