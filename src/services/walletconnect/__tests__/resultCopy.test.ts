import { describeClose } from '../resultCopy';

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
