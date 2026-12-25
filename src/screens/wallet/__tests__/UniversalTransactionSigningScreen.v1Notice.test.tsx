// The signing review of a v1 request says its website can't be verified.
import {
  key,
  openOutcome,
  setupOutcomeHarness,
} from './helpers/reviewOutcomeHarness';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

setupOutcomeHarness();

const TITLE = 'Website not verified';
const ref = (version: 1 | 2) => ({
  version,
  kind: 'request',
  topic: 'topic',
  id: key,
});

it('is shown for v1 and absent for v2', async () => {
  const h = await openOutcome({ locked: false, sign: false });
  expect(h.view.queryByText(TITLE)).toBeNull();
  await h.rerenderWith({ ref: ref(1) });
  expect(h.view.getByText(TITLE)).toBeTruthy();
  await h.rerenderWith({ ref: ref(2) });
  expect(h.view.queryByText(TITLE)).toBeNull();
});

it('does not hold back signing', async () => {
  const h = await openOutcome({ locked: false, sign: false });
  await h.rerenderWith({ ref: ref(1) });
  expect(h.view.queryByRole('checkbox')).toBeNull();
  expect(h.signButton()).toBeEnabled();
});

it('is absent from a group the wallet built', async () => {
  const h = await openOutcome({ locked: false, sign: false, inApp: true });
  expect(h.view.queryByText(TITLE)).toBeNull();
});
