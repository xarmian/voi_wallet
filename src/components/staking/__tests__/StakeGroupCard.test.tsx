/**
 * On My stakes, a screen reader reaches the validator card header (one
 * button naming the validator, staked, rewards and pending reward token) and
 * each pool's Claim and Withdraw on their own, and at large text sizes the
 * figures wrap. Neither StakeGroupCard nor ValidatorRow mounts a blur view.
 */
import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { fireEvent, render, within } from '@testing-library/react-native';
import { ALGO, validatorWith } from '@/services/reti/__tests__/ruleFixtures';
import { StakeGroupCard } from '../StakeGroupCard';
import { ValidatorRow } from '../ValidatorRow';
import type { StakeGroup } from '../stakeGroups';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/utils/haptics', () => ({ hapticImpact: jest.fn() }));
jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));

let mockFontScale = 2;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

const TOKEN = 99n;
const POOL_KEY = { validatorId: 7n, poolId: 1n, poolAppId: 1000n };

const groupWith = (rewardTokenId: bigint, pending: bigint): StakeGroup => ({
  validatorId: 7n,
  validator: validatorWith([[2000n * ALGO]], { rewardTokenId }),
  pools: [
    {
      key: POOL_KEY,
      info: {
        account: 'STAKER',
        balance: 5000n * ALGO,
        totalRewarded: 0n,
        rewardTokenBalance: pending,
        entryRound: 0n,
      },
    },
  ],
  staked: 5000n * ALGO,
  partial: false,
  rewards: { kind: 'updating' },
  rewardTokenBalance: pending,
});

const card = (
  group: StakeGroup,
  options: {
    rewardToken?: { unit: string; decimals: number } | null;
    onPress?: jest.Mock;
  } = {}
) =>
  render(
    <StakeGroupCard
      group={group}
      nativeToken="ALGO"
      rewardToken={options.rewardToken}
      onPress={options.onPress ?? jest.fn()}
      onWithdraw={() => {}}
      onClaim={() => {}}
    />
  );

const STAKED = '5,000 ALGO';

describe('StakeGroupCard header', () => {
  it('is one button naming the validator, staked, rewards and pending reward token', async () => {
    const onPress = jest.fn();
    const view = await card(groupWith(TOKEN, 250n), {
      rewardToken: { unit: 'TKN', decimals: 2 },
      onPress,
    });
    // The staked total as the card shows it (the pool balance matches it).
    expect(view.getAllByText(STAKED)).toHaveLength(2);
    const header = view.getByTestId('stake-group-7');
    expect(header.props.accessibilityRole).toBe('button');
    expect(header.props.accessibilityLabel).toBe(
      `Validator #7, staked ${STAKED}, rewards Updating…, pending reward token 2.5 TKN`
    );
    await fireEvent.press(header);
    expect(onPress).toHaveBeenCalledWith(7n);
  });

  it('names the pending reward token in base units when its unit is unknown', async () => {
    const view = await card(groupWith(TOKEN, 250n));
    expect(view.getByTestId('stake-group-7').props.accessibilityLabel).toBe(
      `Validator #7, staked ${STAKED}, rewards Updating…, pending reward token 250 base units`
    );
  });

  it('has no pending reward token part without a reward token', async () => {
    const view = await card(groupWith(0n, 250n));
    const label: string =
      view.getByTestId('stake-group-7').props.accessibilityLabel;
    expect(label).toBe(`Validator #7, staked ${STAKED}, rewards Updating…`);
    expect(label).not.toContain('pending reward token');
  });
});

describe('StakeGroupCard pool buttons', () => {
  it('leaves Claim and Withdraw outside the header and any accessible ancestor', async () => {
    const view = await card(groupWith(TOKEN, 250n), {
      rewardToken: { unit: 'TKN', decimals: 2 },
    });
    const header = view.getByTestId('stake-group-7');
    for (const id of ['claim-pool-1000', 'withdraw-pool-1000']) {
      const button = view.getByTestId(id);
      const accessibleAncestors: string[] = [];
      for (let node = button.parent; node; node = node.parent) {
        if (node.props.accessible === true) {
          accessibleAncestors.push(String(node.props.testID ?? node.type));
        }
      }
      expect({ id, accessibleAncestors }).toEqual({
        id,
        accessibleAncestors: [],
      });
      expect(within(header).queryByTestId(id)).toBeNull();
    }
  });
});

describe('StakeGroupCard large text', () => {
  it('lets the figures and pool lines wrap instead of truncating', async () => {
    const view = await card(groupWith(TOKEN, 250n), {
      rewardToken: { unit: 'TKN', decimals: 2 },
    });
    const texts = [
      'Updating…', // Rewards value
      '2.5 TKN', // Pending reward token value
      'Pool 1 · app 1000', // pool title
    ];
    // The Staked value and the pool balance show the same figure.
    const staked = view.getAllByText(STAKED);
    expect(staked).toHaveLength(2);
    const elements = [...staked, ...texts.map((text) => view.getByText(text))];
    const shown = (element: (typeof elements)[number]) =>
      [element.props.children].flat().join('');
    expect(
      elements.map((element) => ({
        text: shown(element),
        numberOfLines: element.props.numberOfLines,
      }))
    ).toEqual(
      elements.map((element) => ({
        text: shown(element),
        numberOfLines: undefined,
      }))
    );
  });

  it.each([1, 3.1])(
    'caps the amounts where their digits would split (font scale %s)',
    async (fontScale) => {
      mockFontScale = fontScale;
      const view = await card(groupWith(TOKEN, 250n), {
        rewardToken: { unit: 'TKN', decimals: 2 },
      });
      const amounts = [...view.getAllByText(STAKED), view.getByText('2.5 TKN')];

      expect(amounts).toHaveLength(3);
      for (const { props } of amounts)
        expect(props.maxFontSizeMultiplier).toEqual(
          fontScale === 1 ? undefined : expect.any(Number)
        );
    }
  );
});

it.each([
  [1, undefined, { flexGrow: 1, width: 0 }],
  [
    2,
    'wrap',
    { flexGrow: 1, flexShrink: 0, flexBasis: 'auto', maxWidth: '100%' },
  ],
])(
  'at font scale %s the pool header has flexWrap %s, so its app id stays whole',
  async (fontScale, flexWrap, flex) => {
    mockFontScale = fontScale;
    const view = await card(groupWith(0n, 0n));
    const title = view.getByText('Pool 1 · app 1000');

    expect(StyleSheet.flatten(title.parent!.props.style).flexWrap).toBe(
      flexWrap
    );
    const { fontSize, color, ...rest } = StyleSheet.flatten(title.props.style);
    expect(fontSize).toBe(13);
    expect(color).toBeTruthy();
    expect(rest).toStrictEqual(flex);
  }
);

jest.mock('expo-blur', () => ({
  BlurView: () =>
    require('react').createElement(require('react-native').View, {
      testID: 'blur',
    }),
}));

it.each(['validator', 'stake group'])(
  'mounts no blur in a repeated iOS %s including pool actions',
  async (kind) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    try {
      const view =
        kind === 'validator'
          ? await render(
              <ValidatorRow
                validator={validatorWith([[2000n * ALGO]])}
                name="Validator"
                constraints={null}
                nativeToken="ALGO"
                nowSeconds={0n}
                onPress={jest.fn()}
              />
            )
          : await card(groupWith(TOKEN, 250n));
      expect(
        view.getByText(kind === 'validator' ? 'Validator' : 'Withdraw')
      ).toBeVisible();
      expect(
        view.queryAllByTestId('blur', { includeHiddenElements: true })
      ).toHaveLength(0);
    } finally {
      jest.restoreAllMocks();
    }
  }
);
