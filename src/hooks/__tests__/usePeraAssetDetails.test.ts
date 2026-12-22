import { useLayoutEffect } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import {
  __resetPeraAssetMetadataForTests,
  type PeraAssetDetails,
} from '@/services/assetMetadata/pera';
import { NetworkId } from '@/types/network';
import { fetchBuffered } from '@/utils/fetchBuffered';
import { usePeraAssetDetails } from '../usePeraAssetDetails';

jest.mock('@/utils/fetchBuffered');

const HOUR = 60 * 60_000;
const VERIFIED = { tier: 'verified' };
const TRUSTED = { tier: 'trusted' };
const TIERS: Record<string, string> = { 7: 'verified', 8: 'trusted' };

let now = 0;
/** What each committed render showed, the first one first. */
let shown: (PeraAssetDetails | null | undefined)[];

const mount = (
  assetId: number,
  networkId: NetworkId = NetworkId.ALGORAND_MAINNET
) => {
  shown = [];
  return renderHook(
    (props: { assetId: number; enabled?: boolean }) => {
      const details = usePeraAssetDetails(
        networkId,
        props.assetId,
        props.enabled ?? true
      );
      useLayoutEffect(() => {
        shown.push(details);
      });
      return details;
    },
    { initialProps: { assetId } }
  );
};
const load = async (assetId: number) => {
  const view = await mount(assetId);
  await act(async () => {});
  await view.unmount();
};

beforeEach(() => {
  __resetPeraAssetMetadataForTests();
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.mocked(fetchBuffered).mockImplementation(async (url) => {
    const id = String(url).split('/').at(-2)!;
    return {
      ok: id in TIERS,
      status: id in TIERS ? 200 : 404,
      statusText: '',
      json: async () => ({
        asset_id: Number(id),
        verification_tier: TIERS[id],
      }),
    };
  });
});
afterEach(() => jest.restoreAllMocks());

it('has nothing to show until the first answer', async () => {
  const { result } = await mount(7);
  await act(async () => {});
  expect(shown[0]).toBeUndefined();
  expect(result.current).toEqual(VERIFIED);
});

it('shows the cached details from the first render after a remount', async () => {
  await load(7);
  await mount(7);
  await act(async () => {});
  // Nor is the row rendered a second time for the same answer.
  expect(shown).toEqual([VERIFIED]);
  expect(fetchBuffered).toHaveBeenCalledTimes(1);
});

it('remembers an asset Pera does not know', async () => {
  await load(9);
  await mount(9);
  expect(shown[0]).toBeNull();
});

it('asks again, showing nothing, once the details have expired', async () => {
  await load(7);
  now += HOUR;
  const { result } = await mount(7);
  await act(async () => {});
  expect(shown[0]).toBeUndefined();
  expect(result.current).toEqual(VERIFIED);
  expect(fetchBuffered).toHaveBeenCalledTimes(2);
});

it('keeps the details it shows when they expire', async () => {
  await load(7);
  const view = await mount(7);
  now += HOUR;
  await view.rerender({ assetId: 7 });
  expect(view.result.current).toEqual(VERIFIED);
});

it("never shows another asset's details", async () => {
  await load(7);
  await load(8);
  const view = await mount(7);
  await act(async () => {});
  shown = [];
  await view.rerender({ assetId: 8 });
  expect(shown).toEqual([TRUSTED]);
  shown = [];
  await view.rerender({ assetId: 10 });
  expect(shown[0]).toBeUndefined();
});

it('shows nothing while disabled or on a network without Pera', async () => {
  await load(7);
  const view = await mount(7);
  await view.rerender({ assetId: 7, enabled: false });
  expect(view.result.current).toBeUndefined();
  await view.rerender({ assetId: 7, enabled: true });
  expect(view.result.current).toEqual(VERIFIED);
  const onVoi = await mount(7, NetworkId.VOI_MAINNET);
  expect(onVoi.result.current).toBeUndefined();
});
