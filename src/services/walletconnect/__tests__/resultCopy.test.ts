import { describeApproved, describeClose } from '../resultCopy';

describe('describeApproved', () => {
  it.each([
    ['its name', { name: 'Sample dApp' }, 'Sample dApp'],
    [
      'its host, without a name',
      { url: 'https://sample.example/a' },
      'sample.example',
    ],
    ['a clean name', { name: '\u202ESample\u200F' }, 'Sample'],
    ['a name cut short', { name: 'A'.repeat(30) }, `${'A'.repeat(24)}…`],
    ['no name', {}, 'the site'],
    ['nothing', undefined, 'the site'],
  ])('sends the person back to a connected site by %s', (_name, dapp, site) => {
    expect(describeApproved('proposal', undefined, dapp)).toEqual({
      title: 'Approved',
      message: `Go back to ${site} to continue.`,
      tone: 'success',
    });
  });

  it('says no more than before of a signed request', () => {
    expect(
      describeApproved('request', undefined, { name: 'Sample dApp' })
    ).toEqual({ title: 'Transaction signed', tone: 'success' });
  });
});

describe('describeClose', () => {
  it('names an unsupported network for a proposal refused on its chains', () => {
    expect(describeClose('unsupported-chain', 'proposal')).toEqual({
      title: 'Network not supported',
      message:
        "This dApp asked to connect on a network Voi Wallet doesn't support. Nothing was shared with it.",
      tone: 'ended',
    });
  });

  it('keeps the plain ended card for a request closed on its chain', () => {
    expect(describeClose('unsupported-chain', 'request')).toEqual({
      title: 'Request ended',
      tone: 'ended',
    });
  });

  it('keeps the plain ended card for other proposal exits', () => {
    expect(describeClose('abandoned', 'proposal')).toEqual({
      title: 'Request ended',
      tone: 'ended',
    });
  });
});
