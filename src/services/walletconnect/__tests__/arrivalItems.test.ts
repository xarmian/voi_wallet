import { dappFromMetadata, proposalArrival } from '../arrivalItems';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

describe('dappFromMetadata return scheme', () => {
  it("keeps the validated scheme of the dApp's native redirect", () => {
    expect(
      dappFromMetadata({
        name: 'Sample dApp',
        redirect: { native: 'mydapp://x' },
      })
    ).toEqual({ name: 'Sample dApp', returnScheme: 'mydapp' });
  });

  it.each([
    ['a denied scheme', { native: 'voi://' }],
    ['a web link', { native: 'https://dapp.example' }],
    ['a non-string', { native: 7 }],
    ['no native', {}],
    ['a non-object redirect', 'mydapp://'],
  ])('leaves it out for %s', (_name, redirect) => {
    const dapp = dappFromMetadata({ name: 'Sample dApp', redirect });
    expect(dapp).toEqual({ name: 'Sample dApp' });
    expect(dapp).not.toHaveProperty('returnScheme');
  });

  it('carries it on a proposal arrival', () => {
    const item = proposalArrival({
      ref: { version: 2, kind: 'proposal', topic: 'p', id: 1 },
      payload: {},
      metadata: { name: 'Sample dApp', redirect: { native: 'MyDapp://' } },
      firstSeenMs: 0,
    });
    expect(item.dapp?.returnScheme).toBe('mydapp');
  });
});
