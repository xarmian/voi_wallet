/**
 * Validator 1's box on Algorand mainnet, captured at round 67679841 with
 *   curl "https://mainnet-api.4160.nodely.dev/v2/applications/2714516089/box?name=b64:dgAAAAAAAAAB"
 */
import algosdk from 'algosdk';
import {
  decodeValidatorBoxName,
  decodeValidatorInfo,
  validatorBoxName,
  validatorInfoToParts,
} from '../decode';
import { VALIDATOR_INFO_TYPE } from '../abi';
import { fixtureModel } from './fixtureFiles';

const box = fixtureModel('validatorBox.mainnet.json', algosdk.modelsv2.Box);

describe('validator box', () => {
  it('was captured at a recorded round', () => {
    expect(box.round).toBe(67679841n);
  });

  it('decodes validator 1', () => {
    expect(box.value.length).toBe(1092);
    expect(VALIDATOR_INFO_TYPE.byteLen()).toBe(1092);
    const id = decodeValidatorBoxName(box.name);
    expect(id).toBe(1n);
    const validator = validatorInfoToParts(1n, decodeValidatorInfo(box.value));
    expect(validator.id).toBe(1n);
    expect(validator.config.owner).toBe(
      'RSV2YCHXA7MWGFTX3WYI7TVGAS5W5XH5M7ZQVXPPRQ7DNTNW36OW2TRR6I'
    );
    expect(validator.config.nfdForInfo).toBe(2714599972n);
    expect(validator.config.epochRoundLength).toBe(2592n);
    expect(validator.config.percentToValidator).toBe(50000n);
    expect(validator.config.minEntryStake).toBe(1000000000n);
    expect(validator.config.poolsPerNode).toBe(3n);
    expect(validator.pools[0].poolAppId).toBe(2714622967n);
    expect(validator.pools[0].poolId).toBe(1n);
    expect(BigInt(validator.pools.length)).toBe(validator.state.numPools);
  });

  it('round-trips the box name', () => {
    expect(validatorBoxName(1n)).toEqual(box.name);
  });

  it('throws when the config belongs to another validator', () => {
    expect(() =>
      validatorInfoToParts(2n, decodeValidatorInfo(box.value))
    ).toThrow();
  });

  it('throws on a value of the wrong length', () => {
    expect(() => decodeValidatorInfo(box.value.slice(0, 1091))).toThrow();
    const longer = new Uint8Array(1093);
    longer.set(box.value);
    expect(() => decodeValidatorInfo(longer)).toThrow();
  });

  it('reads only 9-byte v names', () => {
    const ten = new Uint8Array(10);
    ten[0] = 0x76;
    expect(decodeValidatorBoxName(ten)).toBeNull();
    const other = validatorBoxName(1n);
    other[0] = 0x77;
    expect(decodeValidatorBoxName(other)).toBeNull();
  });

  it('stops the pools at the first empty slot', () => {
    const info = decodeValidatorInfo(box.value);
    const pools = (info[2] as algosdk.ABIValue[][]).map((p) => [...p]);
    // Slot 2 empty, slot 3 set: the pool in slot 3 is not read.
    pools[1] = [0n, 0n, 0n];
    pools[2] = [99n, 1n, 1n];
    const changed = [...info];
    changed[2] = pools;
    const validator = validatorInfoToParts(1n, changed);
    expect(validator.pools.map((p) => p.poolAppId)).toEqual([2714622967n]);
  });
});
