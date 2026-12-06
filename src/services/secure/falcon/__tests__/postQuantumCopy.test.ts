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

describe('dApp fee copy', () => {
  const {
    postQuantumFeeBlockedCopy,
    postQuantumFeeAlert,
    postQuantumRequestedFeeCopy,
    postQuantumProposalNote,
    FalconFeeTooLowError,
    FalconSigningCheckError,
    PostQuantumDappFeeError,
    PostQuantumFeeChangedError,
    POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY,
    POST_QUANTUM_FEE_ALERT_TITLE,
    POST_QUANTUM_FEE_CHANGED_COPY,
  } = require('../postQuantum');

  const lead =
    "This request can't be signed with a post-quantum account. Its fee is below what a post-quantum signature needs, and the wallet can't raise it";
  const tail =
    ' The dApp may not support post-quantum accounts. Reject this request, or use a standard account with this dApp.';

  it.each([
    ['other-signer', ', because another signer signs part of the same group.'],
    [
      'incomplete-group',
      ", because the request doesn't hold the whole transaction group.",
    ],
    ['fee-overflow', ', because the fee it needs is too large.'],
    ['unreadable', ", because the wallet can't read part of the request."],
  ])('the blocked copy for %s reads exactly', (reason, clause) => {
    expect(postQuantumFeeBlockedCopy(reason)).toBe(`${lead}${clause}${tail}`);
  });

  it('the requested-fee row and the proposal note read exactly', () => {
    expect(postQuantumRequestedFeeCopy('0.001 VOI')).toBe(
      'Requested by the dApp: 0.001 VOI'
    );
    expect(postQuantumProposalNote(['Voi Network', 'Algorand'])).toBe(
      "Signs with a post-quantum key on Voi Network, Algorand. Many dApps don't support these yet."
    );
  });

  it('the fee alert covers the four sign-time fee refusals, and nothing else', () => {
    const alert = (e: unknown) => postQuantumFeeAlert(e);
    expect(alert(new FalconFeeTooLowError(1000n, 3000n))).toEqual({
      title: POST_QUANTUM_FEE_ALERT_TITLE,
      message: POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY,
    });
    expect(alert(new PostQuantumDappFeeError('other-signer'))).toEqual({
      title: POST_QUANTUM_FEE_ALERT_TITLE,
      message: POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY,
    });
    expect(alert(new PostQuantumFeeChangedError())).toEqual({
      title: POST_QUANTUM_FEE_ALERT_TITLE,
      message: POST_QUANTUM_FEE_CHANGED_COPY,
    });
    expect(alert(new FalconSigningCheckError('Check failed.'))).toEqual({
      title: POST_QUANTUM_FEE_ALERT_TITLE,
      message: 'Check failed.',
    });
    expect(alert(new Error('other'))).toBeNull();
    expect(alert(undefined)).toBeNull();
  });
});
