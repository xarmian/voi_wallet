import { noteSurcharge } from '@/services/transactions/pqFees';
import { messageNoteLength } from './crypto';
import type { MessageFeeQuote } from './types';

export function messageFeeFor(quote: MessageFeeQuote, text: string): bigint {
  const textBytes = new TextEncoder().encode(text).length;
  return quote.fee + noteSurcharge(messageNoteLength(textBytes), quote.minFee);
}
