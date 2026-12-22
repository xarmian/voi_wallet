import React from 'react';
import { Text } from 'react-native';
import { render } from '@testing-library/react-native';
import {
  useLedgerPromptClaim,
  useLedgerPromptClaimed,
} from '../ledgerPromptClaim';

function Holder({ active }: { active: boolean }) {
  useLedgerPromptClaim(active);
  return null;
}
function Reader() {
  return <Text>{useLedgerPromptClaimed() ? 'claimed' : 'free'}</Text>;
}
const tree = (first: boolean, second?: boolean) => (
  <>
    <Reader />
    <Holder active={first} />
    {second !== undefined && <Holder active={second} />}
  </>
);

it('is held until every active holder is inactive or unmounted', async () => {
  const view = await render(tree(false, false));
  expect(view.getByText('free')).toBeTruthy();
  await view.rerender(tree(true, true));
  expect(view.getByText('claimed')).toBeTruthy();
  await view.rerender(tree(false, true));
  expect(view.getByText('claimed')).toBeTruthy();
  await view.rerender(tree(false));
  expect(view.getByText('free')).toBeTruthy();
});
