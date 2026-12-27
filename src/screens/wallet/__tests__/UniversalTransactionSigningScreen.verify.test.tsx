/**
 * The signing review shows WalletConnect Verify's verdict on the
 * request's own website, and a scam report blocks Sign until it is ticked.
 */
import { activateApproval } from './helpers/activateApproval';
import {
  setupOutcomeHarness,
  openOutcome,
  normalUnlock,
  lapse,
  reviewGrant,
  key,
  act,
  fireEvent,
} from './helpers/reviewOutcomeHarness';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

setupOutcomeHarness();

type Review = Awaited<ReturnType<typeof openOutcome>>;

const DAPP = { name: 'Fixture dApp', url: 'https://claimed.example' };
const ORIGIN = 'https://verified-origin.example:8443/path';
const verify = (
  validation: 'VALID' | 'INVALID' | 'UNKNOWN',
  origin = ORIGIN,
  isScam = false
) => ({ validation, origin, isScam });

const SCAM_LABEL = 'Sign a request from a site reported as a scam anyway';
const DANGER_LABEL = 'Acknowledge dangerous transaction warning';
const scamBox = (h: Review) => h.view.getByLabelText(SCAM_LABEL);
const dangerBox = (h: Review) => h.view.getByLabelText(DANGER_LABEL);
const checked = (node: { props: { accessibilityState?: object } }) =>
  (node.props.accessibilityState as { checked?: boolean } | undefined)
    ?.checked === true;

/** Nothing the verdict adds is on screen. */
const expectNoVerdict = (h: Review) => {
  expect(h.view.queryByText(/^Domain verified/)).toBeNull();
  expect(h.view.queryByText("Website doesn't match")).toBeNull();
  expect(h.view.queryByText('Reported as a scam')).toBeNull();
  expect(h.view.queryByLabelText(SCAM_LABEL)).toBeNull();
};

/**
 * Runs Sign's own onConfirm, bypassing the disabled button, so approve()'s own
 * gate is what refuses (the path the post-quantum warning's Continue takes).
 */
type FiberLike = {
  elementType: unknown;
  memoizedProps: { onConfirm?: () => Promise<void> } | null;
  return: FiberLike | null;
};
const pressSignHandler = async (h: Review) => {
  let fiber = (
    h.signButton() as unknown as { unstable_fiber: FiberLike | null }
  ).unstable_fiber;
  while (fiber && !fiber.memoizedProps?.onConfirm) fiber = fiber.return;
  const onConfirm = fiber?.memoizedProps?.onConfirm;
  if (!onConfirm) throw new Error('Missing approval handler');
  await act(async () => {
    await onConfirm();
  });
};

const open = (options: Parameters<typeof openOutcome>[0] = {}) =>
  openOutcome({ locked: false, sign: false, dapp: DAPP, ...options });

it.each([1, 2] as const)(
  'shows the requesting site and hostname when unlocked for WalletConnect v%i without verification',
  async (version) => {
    const dapp = {
      name: 'Fixture dApp',
      url: 'https://good.example@other.example/path',
    };
    const h = await open({ dapp });
    await h.rerenderWith({
      ref: { version, kind: 'request', topic: 'topic', id: 1 },
      verify: version === 2 ? verify('UNKNOWN') : undefined,
    });

    expect(h.view.getByText('Requested by')).toBeVisible();
    expect(h.view.getByText(dapp.name)).toBeVisible();
    expect(h.view.getByText('other.example')).toBeVisible();
    expect(h.view.queryByText(/good\.example/)).toBeNull();
    const disclaimer =
      'The name and address are what the site says about itself.';
    if (version === 2) {
      expect(h.view.getByText(disclaimer)).toBeVisible();
    } else {
      expect(h.view.queryByText(disclaimer)).toBeNull();
      expect(h.view.getByText('Website not verified')).toBeVisible();
    }
  }
);

it('VALID shows the verified host from Verify origin only, with no card', async () => {
  const h = await open({ verify: verify('VALID') });
  expect(
    h.view.getByText('Domain verified: verified-origin.example')
  ).toBeTruthy();
  expect(h.view.queryByText(/^Domain verified.*claimed/)).toBeNull();
  expect(h.view.queryByText("Website doesn't match")).toBeNull();
  expect(h.view.queryByText('Reported as a scam')).toBeNull();
  expect(h.view.queryAllByRole('checkbox')).toHaveLength(0);
  expect(h.signButton()).toBeEnabled();
});

it.each([
  ['UNKNOWN', verify('UNKNOWN')],
  ['no verify', undefined],
])('%s shows nothing new and Sign works', async (_name, v) => {
  const h = await open({ verify: v });
  expectNoVerdict(h);
  expect(h.view.queryAllByRole('checkbox')).toHaveLength(0);
  expect(h.signButton()).toBeEnabled();
  await activateApproval(h.signButton());
  expect(h.modal().props.visible).toBe(true);
});

it('INVALID shows the mismatch card with sign copy and Sign stays enabled', async () => {
  const h = await open({ verify: verify('INVALID', 'https://other.example') });
  expect(h.view.getByText("Website doesn't match")).toBeTruthy();
  expect(
    h.view.getByText(
      'This request came from https://other.example, not https://claimed.example. Sign only if you expected this.'
    )
  ).toBeTruthy();
  expect(h.view.queryByText('Reported as a scam')).toBeNull();
  expect(h.view.queryAllByRole('checkbox')).toHaveLength(0);
  expect(h.signButton()).toBeEnabled();
  await activateApproval(h.signButton());
  expect(h.modal().props.visible).toBe(true);
});

it.each(['VALID', 'INVALID', 'UNKNOWN'] as const)(
  'scam (%s) shows only the red card and blocks Sign until ticked',
  async (validation) => {
    const h = await open({
      verify: verify(validation, 'https://scam.example', true),
    });
    expect(h.view.getByText('Reported as a scam')).toBeTruthy();
    expect(
      h.view.getByText(
        'WalletConnect Verify lists https://scam.example as a known scam or phishing site. Signing a request from this site can empty your accounts.'
      )
    ).toBeTruthy();
    expect(h.view.queryByText("Website doesn't match")).toBeNull();
    expect(h.view.queryByText(/^Domain verified/)).toBeNull();
    expect(h.signButton()).toBeDisabled();
    await activateApproval(h.signButton());
    await pressSignHandler(h);
    expect(h.modal().props.visible).toBe(false);
    expect(h.signer).not.toHaveBeenCalled();

    await fireEvent.press(scamBox(h));
    expect(checked(scamBox(h))).toBe(true);
    expect(h.signButton()).toBeEnabled();
    await activateApproval(h.signButton());
    expect(h.modal().props.visible).toBe(true);
  }
);

it('scam plus a rekey danger needs both ticks', async () => {
  const h = await open({
    verify: verify('INVALID', 'https://scam.example', true),
    danger: true,
    acknowledgeDanger: false,
  });
  expect(h.view.queryAllByRole('checkbox')).toHaveLength(2);
  expect(h.signButton()).toBeDisabled();

  await fireEvent.press(scamBox(h));
  expect(checked(scamBox(h))).toBe(true);
  expect(h.signButton()).toBeDisabled();
  await pressSignHandler(h);
  expect(h.modal().props.visible).toBe(false);

  await fireEvent.press(scamBox(h));
  await fireEvent.press(dangerBox(h));
  expect(checked(scamBox(h))).toBe(false);
  expect(checked(dangerBox(h))).toBe(true);
  expect(h.signButton()).toBeDisabled();
  await pressSignHandler(h);
  expect(h.modal().props.visible).toBe(false);

  await fireEvent.press(scamBox(h));
  expect(h.signButton()).toBeEnabled();
  await activateApproval(h.signButton());
  expect(h.modal().props.visible).toBe(true);
});

it('the scam tick belongs to one request: a new requestKey starts unticked', async () => {
  const h = await open({
    verify: verify('UNKNOWN', 'https://scam.example', true),
  });
  await fireEvent.press(scamBox(h));
  expect(h.signButton()).toBeEnabled();
  await h.rerenderWith({ requestKey: 'another-request' });
  expect(checked(scamBox(h))).toBe(false);
  expect(h.signButton()).toBeDisabled();
});

it('the scam tick clears on lock', async () => {
  const h = await open({
    verify: verify('UNKNOWN', 'https://scam.example', true),
    waitingKeys: [],
  });
  await fireEvent.press(scamBox(h));
  expect(checked(scamBox(h))).toBe(true);
  await lapse('lock');
  await normalUnlock([]);
  expect(reviewGrant.isValid(key)).toBe(false);
  expect(checked(scamBox(h))).toBe(false);
  expect(h.signButton()).toBeDisabled();
});

it('the scam tick clears when the person cancels authentication', async () => {
  const h = await open({
    verify: verify('UNKNOWN', 'https://scam.example', true),
    ledger: true,
  });
  await fireEvent.press(scamBox(h));
  await activateApproval(h.signButton());
  expect(h.modal().props.visible).toBe(true);
  await fireEvent.press(h.view.getByText('Cancel'));
  expect(h.modal().props.visible).toBe(false);
  expect(checked(scamBox(h))).toBe(false);
  expect(h.signButton()).toBeDisabled();
});

it('the in-app route (no walletConnect) shows no verdict', async () => {
  const h = await open({
    inApp: true,
    verify: verify('INVALID', 'https://scam.example', true),
  });
  expectNoVerdict(h);
  expect(h.view.queryAllByRole('checkbox')).toHaveLength(0);
  expect(h.signButton()).toBeEnabled();
});

// Regression: with no scam verdict the danger tick gates Sign
// exactly as before.
describe.each([
  ['rekey', { danger: true }],
  ['close remainder', { closeRemainder: true }],
] as const)('%s danger without a scam verdict', (_kind, danger) => {
  it.each([
    ['verify absent', undefined],
    ['verify VALID', verify('VALID')],
  ])('%s: Sign waits for the danger tick', async (_name, v) => {
    const h = await open({ ...danger, acknowledgeDanger: false, verify: v });
    expect(h.view.queryAllByRole('checkbox')).toHaveLength(1);
    expect(checked(dangerBox(h))).toBe(false);
    expect(h.signButton()).toBeDisabled();
    await activateApproval(h.signButton());
    expect(h.modal().props.visible).toBe(false);
    await fireEvent.press(dangerBox(h));
    expect(h.signButton()).toBeEnabled();
    await activateApproval(h.signButton());
    expect(h.modal().props.visible).toBe(true);
  });
});
