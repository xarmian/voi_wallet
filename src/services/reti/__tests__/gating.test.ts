import { gatingRequirement, pickValueToVerify } from '../rules';
import { validatorWith } from './ruleFixtures';

const held = (...pairs: [bigint, bigint][]) =>
  pairs.map(([assetId, amount]) => ({ assetId, amount }));

describe('gatingRequirement', () => {
  it('none', () => {
    expect(gatingRequirement(validatorWith([[0n]]).config)).toEqual({
      type: 'none',
    });
  });

  it('type 1: assets created by an address, minimum defaulting to 1', () => {
    const { config } = validatorWith([[0n]], {
      entryGatingType: 1n,
      entryGatingAddress: 'CREATOR',
    });
    expect(gatingRequirement(config)).toEqual({
      type: 'assetsCreatedBy',
      creator: 'CREATOR',
      minBalance: 1n,
    });
  });

  it('type 2: one of the listed assets, keeping a set minimum', () => {
    const { config } = validatorWith([[0n]], {
      entryGatingType: 2n,
      entryGatingAssets: [31n, 0n, 42n, 0n],
      gatingAssetMinBalance: 500n,
    });
    expect(gatingRequirement(config)).toEqual({
      type: 'assetIds',
      assetIds: [31n, 42n],
      minBalance: 500n,
    });
  });

  it("type 3: an asset created by one of an NFD's addresses", () => {
    const { config } = validatorWith([[0n]], {
      entryGatingType: 3n,
      entryGatingAssets: [777n, 0n, 0n, 0n],
    });
    expect(gatingRequirement(config)).toEqual({
      type: 'nfdCreatorAddresses',
      nfdAppId: 777n,
      minBalance: 1n,
    });
  });

  it('type 4: a segment of an NFD, never checked here', () => {
    const { config } = validatorWith([[0n]], {
      entryGatingType: 4n,
      entryGatingAssets: [888n, 0n, 0n, 0n],
    });
    expect(gatingRequirement(config)).toEqual({
      type: 'nfdSegment',
      rootNfdAppId: 888n,
    });
  });
});

describe('pickValueToVerify', () => {
  it('type 1: the first held asset from the creator with the minimum', () => {
    const { config } = validatorWith([[0n]], {
      entryGatingType: 1n,
      entryGatingAddress: 'CREATOR',
    });
    const req = gatingRequirement(config);
    expect(pickValueToVerify(req, held([5n, 3n], [6n, 0n]), [6n, 5n])).toBe(5n);
    // The default minimum is 1: a zero balance doesn't qualify.
    expect(pickValueToVerify(req, held([6n, 0n]), [6n])).toBe(0n);
    // Not created by the address.
    expect(pickValueToVerify(req, held([9n, 10n]), [6n])).toBe(0n);
  });

  it('type 2: a listed asset with the set minimum', () => {
    const { config } = validatorWith([[0n]], {
      entryGatingType: 2n,
      entryGatingAssets: [31n, 42n, 0n, 0n],
      gatingAssetMinBalance: 500n,
    });
    const req = gatingRequirement(config);
    expect(pickValueToVerify(req, held([31n, 499n], [42n, 500n]))).toBe(42n);
    expect(pickValueToVerify(req, held([31n, 499n]))).toBe(0n);
  });

  it("type 3: an asset created by one of the NFD's addresses", () => {
    const { config } = validatorWith([[0n]], {
      entryGatingType: 3n,
      entryGatingAssets: [777n, 0n, 0n, 0n],
    });
    const req = gatingRequirement(config);
    expect(pickValueToVerify(req, held([70n, 1n]), [70n, 71n])).toBe(70n);
    expect(pickValueToVerify(req, held([72n, 1n]), [70n, 71n])).toBe(0n);
  });

  it('none and type 4 pick nothing', () => {
    expect(pickValueToVerify({ type: 'none' }, held([1n, 1n]))).toBe(0n);
    expect(
      pickValueToVerify(
        { type: 'nfdSegment', rootNfdAppId: 1n },
        held([1n, 1n])
      )
    ).toBe(0n);
  });
});
