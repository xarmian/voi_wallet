import { hasValidPaymentAsset, splitQuery } from '@/utils/arc0090Uri';
import { canonicalAddress } from '@/utils/canonicalAddress';

export interface AlgorandUriParams {
  address?: string;
  amount?: string; // In smallest units (microVOI/microAlgos)
  asset?: string; // Asset ID, omit for native token
  label?: string; // Receiver's name/identifier
  note?: string; // Modifiable note
  xnote?: string; // Non-modifiable note
}

export interface ParsedAlgorandUri {
  address: string;
  params: AlgorandUriParams;
  isValid: boolean;
  scheme: 'algorand' | 'voi' | 'perawallet';
}

/**
 * Checks if a URI follows the Algorand payment prompt format
 * Supports algorand://, voi://, and perawallet:// schemes
 */
export function isAlgorandPaymentUri(uri: string): boolean {
  const normalizedUri = uri.toLowerCase();
  return (
    normalizedUri.startsWith('algorand://') ||
    normalizedUri.startsWith('voi://') ||
    normalizedUri.startsWith('perawallet://')
  );
}

/**
 * Parses an Algorand payment prompt URI
 * Format: algorand://{address}?{parameters}, voi://{address}?{parameters}, or perawallet://{address}?{parameters}
 */
export function parseAlgorandUri(uri: string): ParsedAlgorandUri | null {
  try {
    const normalizedUri = uri.toLowerCase();

    // Determine scheme
    let scheme: 'algorand' | 'voi' | 'perawallet';
    let withoutScheme: string;

    if (normalizedUri.startsWith('algorand://')) {
      scheme = 'algorand';
      withoutScheme = uri.slice(11); // Remove 'algorand://'
    } else if (normalizedUri.startsWith('voi://')) {
      scheme = 'voi';
      withoutScheme = uri.slice(6); // Remove 'voi://'
    } else if (normalizedUri.startsWith('perawallet://')) {
      scheme = 'perawallet';
      withoutScheme = uri.slice(13); // Remove 'perawallet://'
    } else {
      return null;
    }

    // Split address and parameters
    const [addressPart, paramsPart] = splitQuery(withoutScheme);

    // Address is optional in the URI (for asset opt-in)
    const address = addressPart || '';

    // Parse parameters
    const params: AlgorandUriParams = {};
    let validAsset = true;

    if (paramsPart) {
      const searchParams = new URLSearchParams(paramsPart);

      // Extract supported parameters
      if (searchParams.has('address')) {
        const queryAddress = searchParams.get('address')!;
        params.address = canonicalAddress(queryAddress) ?? queryAddress;
      }

      if (searchParams.has('amount')) {
        const amount = searchParams.get('amount')!;
        // Validate amount is a non-negative integer with reasonable upper bound
        if (/^\d+$/.test(amount)) {
          const amountValue = BigInt(amount);
          // Check reasonable upper bound (max 10B tokens with 6 decimals)
          if (amountValue <= BigInt('10000000000000000')) {
            params.amount = amount;
          }
        }
      }

      validAsset = hasValidPaymentAsset(searchParams);
      const asset = searchParams.get('asset');
      if (validAsset && asset !== null && Number(asset) > 0) {
        params.asset = asset;
      }

      if (searchParams.has('label')) {
        params.label = searchParams.get('label')!;
      }

      if (searchParams.has('note')) {
        params.note = searchParams.get('note')!;
      }

      if (searchParams.has('xnote')) {
        params.xnote = searchParams.get('xnote')!;
      }
    }

    // Use address from path or address parameter
    const finalAddress = address || params.address || '';

    const canonical = canonicalAddress(finalAddress);

    return {
      address: canonical ?? finalAddress,
      params,
      isValid: validAsset && (!finalAddress || canonical !== null),
      scheme,
    };
  } catch (error) {
    console.error('Failed to parse Algorand URI:', error);
    return null;
  }
}
