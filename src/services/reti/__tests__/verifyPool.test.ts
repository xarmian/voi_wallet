import algosdk from 'algosdk';
import { verifyPool, type PoolVerificationSource } from '../verify';
import type { Validator } from '../decode';

const REGISTRY = 2714516089n;
const REGISTRY_ADDRESS = algosdk.getApplicationAddress(REGISTRY).toString();
const POOL_APP = 2714622967n;

const validator = {
  id: 1n,
  pools: [
    { poolId: 1n, poolAppId: POOL_APP, totalStakers: 1n, totalAlgoStaked: 1n },
  ],
} as unknown as Validator;

const source = (
  overrides: Partial<PoolVerificationSource> = {}
): PoolVerificationSource => ({
  registryAppId: REGISTRY,
  creator: REGISTRY_ADDRESS,
  state: { creatorApp: REGISTRY, validatorId: 1n, poolId: 1n },
  validator,
  ...overrides,
});
const key = { validatorId: 1n, poolId: 1n };

describe('verifyPool', () => {
  it('passes when every condition holds', () => {
    expect(verifyPool(POOL_APP, key, source())).toEqual({ ok: true });
  });

  it('fails when the app was not created by the registry address', () => {
    const result = verifyPool(
      POOL_APP,
      key,
      source({ creator: algosdk.getApplicationAddress(1n).toString() })
    );
    expect(result).toEqual({ ok: false, reason: 'creator' });
  });

  it('fails when creatorApp is not the registry', () => {
    expect(
      verifyPool(
        POOL_APP,
        key,
        source({ state: { creatorApp: 1n, validatorId: 1n, poolId: 1n } })
      )
    ).toEqual({ ok: false, reason: 'creatorApp' });
  });

  it('fails when creatorApp is missing', () => {
    expect(
      verifyPool(
        POOL_APP,
        key,
        source({ state: { validatorId: 1n, poolId: 1n } })
      )
    ).toEqual({ ok: false, reason: 'creatorApp' });
  });

  it('fails when the validator id differs', () => {
    expect(
      verifyPool(POOL_APP, { validatorId: 2n, poolId: 1n }, source())
    ).toEqual({ ok: false, reason: 'validatorId' });
  });

  it('fails when the pool id differs', () => {
    expect(
      verifyPool(
        POOL_APP,
        key,
        source({ state: { creatorApp: REGISTRY, validatorId: 1n, poolId: 2n } })
      )
    ).toEqual({ ok: false, reason: 'poolId' });
  });

  it("fails when the validator box doesn't list the app in that slot", () => {
    expect(verifyPool(POOL_APP + 1n, key, source())).toEqual({
      ok: false,
      reason: 'validatorBox',
    });
    expect(verifyPool(POOL_APP, key, source({ validator: undefined }))).toEqual(
      { ok: false, reason: 'validatorBox' }
    );
    expect(
      verifyPool(
        POOL_APP,
        { validatorId: 1n, poolId: 2n },
        source({
          state: { creatorApp: REGISTRY, validatorId: 1n, poolId: 2n },
        })
      )
    ).toEqual({ ok: false, reason: 'validatorBox' });
  });

  it('fails when the pool state is unknown', () => {
    expect(
      verifyPool(
        POOL_APP,
        key,
        source({ creator: undefined, state: undefined })
      )
    ).toEqual({ ok: false, reason: 'creator' });
  });
});
