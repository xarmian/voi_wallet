// Artwork from Pera Wallet's pera-react-native repository (Apache-2.0, see
// LICENSE.pera.txt at the repo root), used as Pera's API terms require.
import React from 'react';
import Svg, { Circle, Path } from 'react-native-svg';
import type { AssetVerificationTier } from '@/types/wallet';

const labels = {
  verified: 'Verified by Pera',
  trusted: 'Trusted by Pera',
  suspicious: 'Flagged as suspicious by Pera',
};

export function PeraVerificationBadge({
  tier,
  size = 16,
}: {
  tier: AssetVerificationTier | undefined;
  size?: number;
}) {
  if (!tier || tier === 'unverified') return null;
  return (
    <Svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      accessible
      accessibilityLabel={labels[tier]}
      accessibilityRole="image"
      testID={`pera-badge-${tier}`}
    >
      {tier === 'suspicious' ? (
        <>
          <Path
            d="M10.7001 1C11.5039 1 12.2461 1.43072 12.6449 2.12865L15.3649 6.88865C15.7585 7.5773 15.7585 8.4227 15.3649 9.11135L12.6449 13.8714C12.2461 14.5693 11.5039 15 10.7001 15H5.29992C4.49608 15 3.75387 14.5693 3.35506 13.8714L0.635058 9.11135C0.241544 8.4227 0.241544 7.5773 0.635058 6.88865L3.35506 2.12865C3.75387 1.43072 4.49608 1 5.29992 1L10.7001 1Z"
            fill="#FF6D5F"
          />
          <Path
            d="M8.00195 5L8.00195 8"
            stroke="white"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Circle cx="8.00195" cy="11" r="0.5" fill="white" stroke="white" />
        </>
      ) : (
        <>
          {tier === 'verified' ? (
            <Circle cx="8" cy="8" r="8" fill="#CEEEFE" />
          ) : (
            <Path
              d="M6.76474 0.186023L2.70312 1.69021C1.76707 2.03425 1.00195 3.12239 1.00195 4.09851V10.0433C1.00195 10.9874 1.63684 12.2275 2.41009 12.7956L5.91009 15.3639C7.05777 16.212 8.94614 16.212 10.0938 15.3639L13.5938 12.7956C14.3671 12.2275 15.002 10.9874 15.002 10.0433V4.09851C15.002 3.11439 14.2368 2.02625 13.3008 1.68221L9.23916 0.186023C8.5473 -0.0620077 7.44032 -0.0620077 6.76474 0.186023Z"
              fill="#2CB7BC"
            />
          )}
          <Path
            d="M5 8.75349L6.63452 11L11 5"
            stroke={tier === 'verified' ? '#0D7FFF' : 'white'}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </Svg>
  );
}
