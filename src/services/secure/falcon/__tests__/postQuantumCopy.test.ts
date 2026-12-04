/**
 * What a post-quantum account's phrase restores: in Voi Wallet, importing it
 * restores the post-quantum account; other wallets show a different, empty
 * account. Nothing to turn on first.
 */
import {
  POST_QUANTUM_DELETE_NOTE,
  POST_QUANTUM_PHRASE_RESTORE_COPY,
} from '../postQuantum';

it('the phrase restore copy reads exactly', () => {
  expect(POST_QUANTUM_PHRASE_RESTORE_COPY).toBe(
    'This phrase restores a post-quantum account in Voi Wallet, on a device that supports post-quantum accounts. Other wallets that restore it will show a different, empty account.'
  );
});

it('the delete note reads exactly', () => {
  expect(POST_QUANTUM_DELETE_NOTE).toBe(
    'Its phrase restores it in Voi Wallet, on a device that supports post-quantum accounts. Other wallets that restore this phrase will show a different, empty account.'
  );
});

it('neither mentions a setting to turn on', () => {
  for (const copy of [
    POST_QUANTUM_PHRASE_RESTORE_COPY,
    POST_QUANTUM_DELETE_NOTE,
  ]) {
    expect(copy).not.toMatch(/Experimental/i);
    expect(copy).not.toMatch(/turn on/i);
  }
});
