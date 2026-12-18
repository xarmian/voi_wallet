import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
/**
 * About staking: what staking with a Réti pool is, who runs the pools, where
 * rewards come from and that they are not guaranteed, that keys stay with
 * the user, and the fees and minimums. Plain text in a scroll view, so it
 * stays readable and scrolls at any text size.
 */
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import React, { useEffect } from 'react';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { GlassCard } from '@/components/common/GlassCard';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { useIsStakingEnabled } from '@/store/experimentalStore';

type Nav = NativeStackNavigationProp<WalletStackParamList, 'StakingHelp'>;

const SECTIONS: readonly { title: string; body: string }[] = [
  {
    title: 'What staking is',
    body: "You add ALGO to a staking pool run by a validator. The validator uses the pool's stake to take part in consensus and propose blocks on Algorand. Your ALGO sits in the pool's on-chain contract, not with Voi Wallet, and you can withdraw it.",
  },
  {
    title: 'Réti pools',
    body: "Réti is an open, on-chain staking protocol on Algorand. Anyone can run a validator and its pools. Each validator sets its own terms: commission, a minimum stake to enter, a cap on each pool's total stake, and any token or NFD requirements.",
  },
  {
    title: 'Independent pools',
    body: "Pools are run by independent operators. Voi Wallet does not run, administer, endorse or vet any pool, and can't recover funds from one. Choose a validator you trust.",
  },
  {
    title: 'Where rewards come from',
    body: "Pools earn block rewards when their validator produces blocks, and share them with stakers after the validator's commission. Rewards depend on the validator staying online and on network rules, and can change or stop.",
  },
  {
    title: 'No guarantee',
    body: "Rewards are not guaranteed, and past rewards don't predict future ones. Voi Wallet shows the figures pools publish on chain and doesn't promise any return.",
  },
  {
    title: 'Your keys',
    body: "Your keys stay on this device or your Ledger, and Voi Wallet's makers never receive them or your funds. Every stake and withdrawal is a transaction you approve and sign yourself.",
  },
  {
    title: 'Fees and minimums',
    body: 'Staking and withdrawing cost network fees. Your account keeps its minimum balance, and a validator may set a minimum stake to enter its pools.',
  },
  {
    title: 'Not advice',
    body: 'Nothing here is financial, investment or tax advice.',
  },
];

export default function StakingHelpScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY, onScroll } = useHeaderFrost();
  const navigation = useNavigation<Nav>();
  // Staking is an experimental feature: leave while its setting is off.
  const stakingEnabled = useIsStakingEnabled();
  useEffect(() => {
    if (!stakingEnabled) navigation.goBack();
  }, [stakingEnabled, navigation]);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="About staking"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={tabBar.content(styles.content)}
        >
          {SECTIONS.map((section) => (
            <GlassCard
              key={section.title}
              noBlur
              variant="medium"
              padding="md"
              style={styles.section}
            >
              <Text style={styles.heading} accessibilityRole="header">
                {section.title}
              </Text>
              <Text style={styles.body}>{section.body}</Text>
            </GlassCard>
          ))}
        </Animated.ScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { flex: 1 },
    content: { padding: theme.spacing.md, paddingBottom: 40 },
    section: { marginBottom: theme.spacing.md },
    heading: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    body: { ...theme.typography.body, color: theme.colors.textSecondary },
  });
