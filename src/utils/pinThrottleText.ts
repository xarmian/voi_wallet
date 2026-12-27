import { formatTimeLeft } from '@/services/backup/oldPinCopy';

type SecretNoun = 'PIN' | 'passphrase';

export function pinLockedText(noun: SecretNoun, msLeft: number) {
  return `Too many wrong tries, so ${noun} entry is paused. Try again in ${formatTimeLeft(msLeft)}.`;
}

export function attemptsLeftText(attemptsRemaining: number | null) {
  if (attemptsRemaining === null || attemptsRemaining === 0) return null;
  return `${attemptsRemaining} ${attemptsRemaining === 1 ? 'attempt' : 'attempts'} remaining`;
}

export function pinRefusedText(
  noun: SecretNoun,
  attemptsRemaining: number | null
) {
  return `Incorrect ${noun}. ${attemptsLeftText(attemptsRemaining) ?? 'Try again'}.`;
}
