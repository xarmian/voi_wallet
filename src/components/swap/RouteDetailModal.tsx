/**
 * Route Detail Modal
 * Displays hop-by-hop route information for a swap
 */

import { columnStyle } from '@/constants/layout';
import { useMotion } from '@/hooks/useMotion';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Animated,
  ActivityIndicator,
  Dimensions,
  Pressable,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '../../constants/themes';
import {
  SwapToken,
  UnifiedRoute,
  UnifiedRoutePool,
} from '../../services/swap/types';
import { useNetworkStore } from '../../store/networkStore';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { getTokenImageSource } from '../../utils/tokenImages';

interface RouteDetailModalProps {
  visible: boolean;
  route: UnifiedRoute;
  inputToken: SwapToken;
  outputToken: SwapToken;
  estimatedOutput?: string;
  minimumOutput?: string;
  onClose: () => void;
}

interface RouteStep {
  pool: UnifiedRoutePool;
  hopIndex: number;
  poolIndex: number;
  tokenIn?: SwapToken;
  tokenOut?: SwapToken;
}

export const RouteDetailModal: React.FC<RouteDetailModalProps> = ({
  visible,
  route,
  inputToken,
  outputToken,
  estimatedOutput,
  minimumOutput,
  onClose,
}) => {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const currentNetwork = useNetworkStore((state) => state.currentNetwork);

  const [routeSteps, setRouteSteps] = useState<RouteStep[]>([]);
  const [loading, setLoading] = useState(true);
  const { reduced } = useMotion();
  const [slideAnim] = useState(new Animated.Value(0));
  // The lock cover hides the Modal without closing it. The entrance follows
  // both, so it plays again after unlock.
  const covered = useCoverPaused();
  const shown = visible && !covered;

  useEffect(() => {
    if (visible) {
      loadRouteDetails();
    } else {
      // Reset loading state when modal closes
      setLoading(true);
      setRouteSteps([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load/reset keyed on visible/route, never on the lock cover; loadRouteDetails is read at that commit.
  }, [visible, route]);

  useEffect(() => {
    if (shown) {
      Animated.spring(slideAnim, {
        toValue: 1,
        useNativeDriver: true,
        tension: 65,
        friction: 11,
      }).start();
    } else {
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }).start();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open/close animation keyed on shown; slideAnim is a stable Animated ref that never changes identity.
  }, [shown]);

  const loadRouteDetails = async () => {
    setLoading(true);
    try {
      if (!route) {
        console.warn('RouteDetailModal: No route provided');
        setRouteSteps([]);
        setLoading(false);
        return;
      }

      let steps: RouteStep[] = [];

      // Handle direct routes with pools array
      if (
        route.type === 'direct' &&
        route.pools &&
        Array.isArray(route.pools) &&
        route.pools.length > 0
      ) {
        steps = route.pools.map((pool, index) => {
          const tokenIn = index === 0 ? inputToken : undefined;
          const tokenOut =
            index === route.pools!.length - 1 ? outputToken : undefined;

          return {
            pool,
            hopIndex: 0,
            poolIndex: index,
            tokenIn,
            tokenOut,
          };
        });
      }

      // Handle multi-hop routes with hops array
      if (
        route.type === 'multi-hop' &&
        route.hops &&
        Array.isArray(route.hops) &&
        route.hops.length > 0
      ) {
        steps = route.hops.flatMap((hop, hopIndex) => {
          if (
            !hop.pools ||
            !Array.isArray(hop.pools) ||
            hop.pools.length === 0
          ) {
            console.warn(
              `RouteDetailModal: Hop ${hopIndex} has no pools or invalid pools array`
            );
            return [];
          }

          // Get tokens for this hop from the hop's inputToken/outputToken (SwapToken | null)
          const hopInputToken =
            hopIndex === 0 ? inputToken : hop.inputToken || undefined;
          const hopOutputToken =
            hopIndex === route.hops!.length - 1
              ? outputToken
              : hop.outputToken || undefined;

          return hop.pools.map((pool, poolIndex) => {
            // First pool of hop uses hop's inputToken
            const isFirstPoolInHop = poolIndex === 0;
            // Last pool of hop uses hop's outputToken
            const isLastPoolInHop = poolIndex === hop.pools.length - 1;

            let tokenIn: SwapToken | undefined;
            let tokenOut: SwapToken | undefined;

            if (isFirstPoolInHop && isLastPoolInHop) {
              // Single pool in hop
              tokenIn = hopInputToken;
              tokenOut = hopOutputToken;
            } else if (isFirstPoolInHop) {
              // First pool: input is hop's inputToken
              tokenIn = hopInputToken;
              tokenOut = hopOutputToken;
            } else if (isLastPoolInHop) {
              // Last pool: output is hop's outputToken
              tokenIn = hopInputToken;
              tokenOut = hopOutputToken;
            } else {
              // Middle pools
              tokenIn = hopOutputToken;
              tokenOut = hopOutputToken;
            }

            return {
              pool,
              hopIndex,
              poolIndex,
              tokenIn,
              tokenOut,
            };
          });
        });
      }

      if (steps.length === 0) {
        console.warn(
          'RouteDetailModal: No route steps generated. Route structure:',
          {
            type: route.type,
            totalPools: route.totalPools,
            pools: route.pools?.length,
            hops: route.hops?.length,
          }
        );
      } else {
        console.log(`RouteDetailModal: Generated ${steps.length} route steps`);
      }

      setRouteSteps(steps);
    } catch (error) {
      console.error('Error loading route details:', error);
      setRouteSteps([]);
    } finally {
      setLoading(false);
    }
  };

  const formatAmount = (amount: string, decimals: number = 6): string => {
    try {
      // API returns amounts in base units, convert to display units
      const value = parseFloat(amount) / Math.pow(10, decimals);
      if (isNaN(value)) return amount;

      return value.toLocaleString(undefined, {
        minimumFractionDigits: 0,
        maximumFractionDigits: Math.min(decimals, 6),
      });
    } catch {
      return amount;
    }
  };

  const renderTokenIcon = (
    token: SwapToken | undefined,
    fallbackSymbol: string
  ) => {
    if (!token) {
      return (
        <View style={styles.tokenIcon}>
          <Text style={styles.tokenIconText}>{fallbackSymbol[0]}</Text>
        </View>
      );
    }

    const imageSource = getTokenImageSource(token, currentNetwork);

    if (imageSource) {
      if (imageSource.type === 'uri') {
        return (
          <Image
            source={{ uri: imageSource.uri }}
            style={styles.tokenIcon}
            contentFit="cover"
            cachePolicy="memory-disk"
            recyclingKey={imageSource.uri}
            placeholder={require('../../../assets/icon.png')}
          />
        );
      } else {
        return <Image source={imageSource.source} style={styles.tokenIcon} />;
      }
    }

    // Fallback to placeholder
    return (
      <View style={styles.tokenIcon}>
        <Text style={styles.tokenIconText}>
          {token.symbol?.[0] || fallbackSymbol[0]}
        </Text>
      </View>
    );
  };

  const translateY = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [600, 0],
  });

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessible={false}
        />
        <Animated.View
          style={[
            styles.modalContainer,
            !reduced && { transform: [{ translateY }] },
          ]}
        >
          {/* Header */}
          <View style={styles.header}>
            <Text style={styles.title}>Route Details</Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Ionicons name="close" size={24} color={themeColors.text} />
            </TouchableOpacity>
          </View>

          {/* Content */}
          <View style={styles.scrollContainer}>
            <ScrollView
              style={styles.scrollView}
              contentContainerStyle={styles.scrollContent}
              showsVerticalScrollIndicator={true}
              bounces={true}
            >
              {loading ? (
                <View style={styles.loadingContainer}>
                  <ActivityIndicator size="large" color={themeColors.primary} />
                  <Text style={styles.loadingText}>
                    Loading route details...
                  </Text>
                </View>
              ) : routeSteps.length === 0 ? (
                <View style={styles.loadingContainer}>
                  <Text style={styles.loadingText}>No route steps found</Text>
                  <Text style={styles.loadingText}>
                    Route: {route ? JSON.stringify(route, null, 2) : 'null'}
                  </Text>
                </View>
              ) : (
                <>
                  {/* Summary */}
                  <View style={styles.summaryContainer}>
                    <View style={styles.summaryRow}>
                      <Text style={styles.summaryLabel}>Total Pools</Text>
                      <Text style={styles.summaryValue}>
                        {routeSteps.length}
                      </Text>
                    </View>
                    <View style={styles.summaryRow}>
                      <Text style={styles.summaryLabel}>Route Type</Text>
                      <Text style={styles.summaryValue}>
                        {route?.type === 'direct' ? 'Direct' : 'Multi-hop'}
                      </Text>
                    </View>
                    {route?.hops && (
                      <View style={styles.summaryRow}>
                        <Text style={styles.summaryLabel}>Hops</Text>
                        <Text style={styles.summaryValue}>
                          {route.hops.length}
                        </Text>
                      </View>
                    )}
                  </View>

                  {/* Route Steps */}
                  {routeSteps.map((step, index) => (
                    <View key={index}>
                      <View style={styles.stepContainer}>
                        {/* Step Number */}
                        <View style={styles.stepHeader}>
                          <View style={styles.stepNumber}>
                            <Text style={styles.stepNumberText}>
                              {index + 1}
                            </Text>
                          </View>
                          <Text style={styles.dexName}>
                            {step.pool.dex.toUpperCase()}
                          </Text>
                        </View>

                        {/* Token Pair */}
                        <View style={styles.tokenPair}>
                          <View style={styles.tokenInfo}>
                            {renderTokenIcon(step.tokenIn, inputToken.symbol)}
                            <View style={styles.tokenFigures}>
                              <Text style={styles.tokenSymbol}>
                                {step.tokenIn?.symbol || inputToken.symbol}
                              </Text>
                              <Text style={styles.tokenAmount}>
                                {formatAmount(
                                  step.pool.inputAmount,
                                  step.tokenIn?.decimals || inputToken.decimals
                                )}
                              </Text>
                            </View>
                          </View>

                          <Ionicons
                            name="arrow-down"
                            size={20}
                            color={themeColors.primary}
                          />

                          <View style={styles.tokenInfo}>
                            {renderTokenIcon(step.tokenOut, outputToken.symbol)}
                            <View style={styles.tokenFigures}>
                              <Text style={styles.tokenSymbol}>
                                {step.tokenOut?.symbol || outputToken.symbol}
                              </Text>
                              <Text style={styles.tokenAmount}>
                                {formatAmount(
                                  step.pool.outputAmount,
                                  step.tokenOut?.decimals ||
                                    outputToken.decimals
                                )}
                              </Text>
                            </View>
                          </View>
                        </View>

                        {/* Pool Info */}
                        <View style={styles.poolInfo}>
                          <View style={styles.poolInfoRow}>
                            <Text style={styles.poolInfoLabel}>Pool ID</Text>
                            <Text style={styles.poolInfoValue}>
                              {step.pool.poolId}
                            </Text>
                          </View>
                        </View>
                      </View>

                      {/* Arrow between steps */}
                      {index < routeSteps.length - 1 && (
                        <View style={styles.stepArrow}>
                          <Ionicons
                            name="chevron-down"
                            size={24}
                            color={themeColors.textMuted}
                          />
                        </View>
                      )}
                    </View>
                  ))}

                  {/* Final Output Summary */}
                  <View style={styles.finalSummary}>
                    <View style={styles.finalSummaryContent}>
                      <View style={styles.finalSummaryRow}>
                        <Text style={styles.finalSummaryLabel}>
                          Estimated output
                        </Text>
                        <Text style={styles.finalSummaryValue}>
                          {formatAmount(
                            estimatedOutput || '0',
                            outputToken.decimals
                          )}{' '}
                          {outputToken.symbol}
                        </Text>
                      </View>
                      <View style={styles.finalSummaryRow}>
                        <Text style={styles.finalSummaryLabel}>
                          Minimum received
                        </Text>
                        <Text style={styles.minimumValue}>
                          {formatAmount(
                            minimumOutput || '0',
                            outputToken.decimals
                          )}{' '}
                          {outputToken.symbol}
                        </Text>
                      </View>
                    </View>
                  </View>
                </>
              )}
            </ScrollView>
          </View>
        </Animated.View>
      </View>
    </AppModal>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'flex-end',
    },
    backdrop: {
      flex: 1,
      width: '100%',
    },
    modalContainer: {
      ...columnStyle,
      backgroundColor: theme.colors.modalBackground,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.lg,
      height: Dimensions.get('window').height * 0.85,
      maxHeight: '85%',
      flexDirection: 'column',
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      ...theme.shadows.lg,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
      flexShrink: 0,
    },
    title: {
      ...theme.typography.heading2,
      flexShrink: 1,
      color: theme.colors.text,
    },
    closeButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.surfaceAlt,
      borderRadius: theme.borderRadius.pill,
    },
    scrollContainer: {
      flex: 1,
      minHeight: 0,
      overflow: 'hidden',
    },
    scrollView: {
      flex: 1,
    },
    scrollContent: {
      paddingBottom: theme.spacing.sm,
    },
    loadingContainer: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xl,
      gap: theme.spacing.sm,
    },
    loadingText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    summaryContainer: {
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      gap: theme.spacing.sm,
    },
    summaryRow: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    summaryLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    summaryValue: {
      flexShrink: 1,
      marginLeft: 'auto',
      textAlign: 'right',
      fontVariant: ['tabular-nums'],
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    stepContainer: {
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      gap: theme.spacing.sm,
    },
    stepHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    stepNumber: {
      minWidth: 30,
      minHeight: 30,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepNumberText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.buttonText,
    },
    dexName: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    tokenPair: { gap: theme.spacing.sm, alignItems: 'center' },
    tokenFigures: { flexShrink: 1 },
    tokenInfo: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      width: '100%',
    },
    tokenIcon: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: theme.colors.primary + '20',
      alignItems: 'center',
      justifyContent: 'center',
    },
    tokenIconText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.primaryDark,
    },
    tokenSymbol: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    tokenAmount: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    poolInfo: {
      paddingTop: theme.spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    poolInfoRow: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    poolInfoLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    poolInfoValue: {
      flexShrink: 1,
      marginLeft: 'auto',
      textAlign: 'right',
      fontVariant: ['tabular-nums'],
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    stepArrow: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xs,
    },
    finalSummary: {
      marginTop: theme.spacing.sm,
      backgroundColor: theme.colors.successLight,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
    },
    finalSummaryContent: {
      gap: theme.spacing.xs,
    },
    finalSummaryRow: {
      flexWrap: 'wrap',
      columnGap: theme.spacing.sm,
      rowGap: theme.spacing.xs,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    finalSummaryLabel: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    finalSummaryValue: {
      flexShrink: 1,
      marginLeft: 'auto',
      textAlign: 'right',
      fontVariant: ['tabular-nums'],
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.success,
    },
    minimumValue: {
      flexShrink: 1,
      marginLeft: 'auto',
      textAlign: 'right',
      fontVariant: ['tabular-nums'],
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
  });
