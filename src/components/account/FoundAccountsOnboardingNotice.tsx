import React, { useState } from 'react';
import FoundAccountsNotice from './FoundAccountsNotice';
import { useFoundAccountsSummary } from '@/hooks/useFoundAccountsSummary';
import { actionableOf } from '@/services/secure/foundAccountsCount';

const BODY =
  "Keys for accounts that aren't in your list were found on this device. Set up your wallet first, then you can restore them from Home.";

/**
 * Tells a device with no wallet yet that keys were found on it. Reads the
 * summary only (no key). Restoring needs an unlocked wallet, so there is no
 * Review here; dismissing hides the notice while this screen is mounted and
 * records nothing, so Home still announces the keys after setup.
 */
export default function FoundAccountsOnboardingNotice() {
  const { summary } = useFoundAccountsSummary();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed || !summary || summary.presentCount === 0) return null;
  const shown = actionableOf(summary);
  if (shown.count === 0) return null;

  return (
    <FoundAccountsNotice
      count={shown.count}
      address={shown.address}
      body={BODY}
      onDismiss={() => setDismissed(true)}
    />
  );
}
