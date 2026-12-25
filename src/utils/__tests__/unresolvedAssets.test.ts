import {
  isAssetListIncomplete,
  unresolvedAssetsText,
} from '../unresolvedAssets';

it.each([
  [undefined, null],
  [{}, null],
  [{ unresolvedAssets: 1 }, '1 asset is still loading'],
  [{ unresolvedAssets: 3 }, '3 assets are still loading'],
  [{ tokensUnavailable: true }, "Some tokens couldn't be loaded"],
  [
    { unresolvedAssets: 3, tokensUnavailable: true },
    "3 assets are still loading. Some tokens couldn't be loaded",
  ],
])('%j reads %s', (balance, text) => {
  expect(unresolvedAssetsText(balance)).toBe(text);
  expect(isAssetListIncomplete(balance)).toBe(text !== null);
});
