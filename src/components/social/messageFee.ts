import { formatNativeBalance } from '@/utils/bigint';

/** What a message costs, in microVOI, or why that isn't known. */
export type MessageFee = bigint | 'checking' | 'unavailable';

/** Every digit counts: a higher fee than the one shown is not signed. */
export const formatMessageFee = (fee: bigint): string =>
  `${formatNativeBalance(fee, 'VOI', { decimals: 6 })} VOI`;
