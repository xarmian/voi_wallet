import { deriveLedgerChatKey, LEDGER_CHAT_METHOD } from '../chatKeys';
import { vectors, hex } from '../../ledger/__tests__/authVectors';
const signature = Uint8Array.from({ length: 64 }, (_, i) => (i * 7 + 3) & 255);
it('pins the Ledger method and derivation for the rekeyed account', () => {
  expect(LEDGER_CHAT_METHOD).toBe('ledger-auth-v1');
  const key = deriveLedgerChatKey(signature, vectors[1].account);
  expect(hex(key.secretKey)).toBe(
    '181614b4d1b4595efe194618708b2fcc1167e5cae040a66453a10e4db5a45c73'
  );
  expect(key.pk).toBe('pEmtLm8grN1XYasj1oyMEgq7ZnWJHUKXLMFnst2VhT8=');
  expect(deriveLedgerChatKey(signature, vectors[0].account).pk).not.toBe(
    key.pk
  );
});
it.each([signature.slice(1), new Uint8Array(64)])(
  'refuses unusable signatures',
  (sig) => {
    expect(() => deriveLedgerChatKey(sig, vectors[1].account)).toThrow(
      'Not a usable 64-byte signature'
    );
  }
);
