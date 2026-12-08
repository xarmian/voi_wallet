/**
 * packGroupResources puts simulate's unnamed resources into a group's app
 * calls within the protocol limits (4 accounts, 8 references a transaction).
 */
import algosdk from 'algosdk';
import {
  MAX_ACCOUNTS,
  MAX_REFERENCES,
  ResourcePackingError,
  packGroupResources,
  type AppCallSpec,
  type TxnSpec,
} from '../resources';

const addr = (n: number) => algosdk.encodeAddress(new Uint8Array(32).fill(n));
const S = addr(1);
const name = (s: string) => new TextEncoder().encode(s);

const call = (
  appId: bigint,
  extra: Partial<AppCallSpec> = {}
): AppCallSpec => ({
  type: 'appl',
  sender: S,
  appId,
  accounts: [],
  foreignApps: [],
  foreignAssets: [],
  boxes: [],
  ...extra,
});
const pay: TxnSpec = { type: 'pay', sender: S };

const refs = (spec: TxnSpec) =>
  spec.type === 'appl'
    ? spec.accounts.length +
      spec.foreignApps.length +
      spec.foreignAssets.length +
      spec.boxes.length
    : 0;
const appl = (spec: TxnSpec) => {
  if (spec.type !== 'appl') throw new Error('not an app call');
  return spec;
};

describe('packGroupResources', () => {
  it('puts a transaction’s own resources on that transaction', () => {
    const out = packGroupResources([call(10n), call(20n)], {
      txnResults: [
        {},
        {
          unnamedResourcesAccessed: {
            accounts: [addr(5)],
            apps: [30n],
            assets: [40n],
            boxes: [{ app: 20n, name: name('b') }],
          },
        },
      ],
    });
    expect(appl(out[0]).accounts).toEqual([]);
    expect(appl(out[1]).accounts).toEqual([addr(5)]);
    expect(appl(out[1]).foreignApps).toEqual([30n]);
    expect(appl(out[1]).foreignAssets).toEqual([40n]);
    expect(appl(out[1]).boxes).toEqual([{ appIndex: 20n, name: name('b') }]);
  });

  it('refuses a transaction’s own resources on a transaction that is not an app call', () => {
    expect(() =>
      packGroupResources([pay, call(10n)], {
        txnResults: [{ unnamedResourcesAccessed: { accounts: [addr(5)] } }, {}],
      })
    ).toThrow(ResourcePackingError);
  });

  it('does not copy the input', () => {
    const input = [call(10n)];
    packGroupResources(input, {
      txnResults: [{}],
      unnamedResourcesAccessed: { accounts: [addr(5)] },
    });
    expect(input[0].accounts).toEqual([]);
  });

  it('puts a group account on the first app call with room, never on a payment', () => {
    const full = call(10n, {
      accounts: [addr(11), addr(12), addr(13), addr(14)],
    });
    const out = packGroupResources([pay, full, call(20n)], {
      txnResults: [{}, {}, {}],
      unnamedResourcesAccessed: { accounts: [addr(5)] },
    });
    expect(appl(out[1]).accounts).toHaveLength(MAX_ACCOUNTS);
    expect(appl(out[2]).accounts).toEqual([addr(5)]);
  });

  it('skips the implicit ones: the sender, the called app and its address', () => {
    const out = packGroupResources([call(10n)], {
      txnResults: [{}],
      unnamedResourcesAccessed: {
        accounts: [S, algosdk.getApplicationAddress(10n).toString()],
        apps: [10n],
      },
    });
    expect(refs(out[0])).toBe(0);
  });

  it('puts a box on a transaction that calls its app, else lists the app with it', () => {
    const out = packGroupResources([call(10n), call(20n)], {
      txnResults: [{}, {}],
      unnamedResourcesAccessed: {
        boxes: [
          { app: 20n, name: name('own') },
          { app: 30n, name: name('other') },
        ],
      },
    });
    expect(appl(out[1]).boxes).toEqual([{ appIndex: 20n, name: name('own') }]);
    expect(appl(out[0]).foreignApps).toEqual([30n]);
    expect(appl(out[0]).boxes).toEqual([
      { appIndex: 30n, name: name('other') },
    ]);
  });

  it('puts both halves of a local-state or holding pair on one transaction', () => {
    const out = packGroupResources(
      [
        call(10n, { accounts: [addr(11), addr(12), addr(13), addr(14)] }),
        call(20n),
      ],
      {
        txnResults: [{}, {}],
        unnamedResourcesAccessed: {
          appLocals: [{ account: addr(6), app: 30n }],
          assetHoldings: [{ account: addr(7), asset: 40n }],
        },
      }
    );
    const second = appl(out[1]);
    expect(second.accounts).toEqual([addr(6), addr(7)]);
    expect(second.foreignApps).toEqual([30n]);
    expect(second.foreignAssets).toEqual([40n]);
  });

  it('places local-state and holding pairs before plain accounts, so an account is listed once', () => {
    const out = packGroupResources([call(10n)], {
      txnResults: [{}],
      unnamedResourcesAccessed: {
        accounts: [addr(7)],
        assetHoldings: [{ account: addr(7), asset: 40n }],
      },
    });
    expect(appl(out[0]).accounts).toEqual([addr(7)]);
  });

  it('adds extra box references as empty box references', () => {
    const out = packGroupResources([call(10n)], {
      txnResults: [{}],
      unnamedResourcesAccessed: { extraBoxRefs: 2 },
    });
    expect(appl(out[0]).boxes).toEqual([
      { appIndex: 0n, name: new Uint8Array() },
      { appIndex: 0n, name: new Uint8Array() },
    ]);
  });

  it('keeps every app call within 8 references, spilling to the next', () => {
    const out = packGroupResources([call(10n), call(20n)], {
      txnResults: [{}, {}],
      unnamedResourcesAccessed: {
        apps: [31n, 32n, 33n, 34n, 35n, 36n, 37n, 38n, 39n],
      },
    });
    expect(refs(out[0])).toBe(MAX_REFERENCES);
    expect(appl(out[1]).foreignApps).toEqual([39n]);
  });

  it('throws when nothing has room', () => {
    expect(() =>
      packGroupResources([call(10n)], {
        txnResults: [{}],
        unnamedResourcesAccessed: {
          accounts: [addr(11), addr(12), addr(13), addr(14), addr(15)],
        },
      })
    ).toThrow(ResourcePackingError);
    expect(() =>
      packGroupResources([pay], {
        txnResults: [{}],
        unnamedResourcesAccessed: { apps: [30n] },
      })
    ).toThrow(ResourcePackingError);
  });

  it('throws when a transaction’s own resources overflow it', () => {
    expect(() =>
      packGroupResources([call(10n)], {
        txnResults: [
          {
            unnamedResourcesAccessed: {
              apps: [31n, 32n, 33n, 34n, 35n, 36n, 37n, 38n, 39n],
            },
          },
        ],
      })
    ).toThrow(ResourcePackingError);
  });
});
