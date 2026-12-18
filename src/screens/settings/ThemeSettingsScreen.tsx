/**
 * Theme Screen
 *
 * Pushed Settings screen for the base theme and NFT theme options (TASK-435:
 * was a slide-up modal). Changes apply live, so the screen stays open; "Change
 * NFT" pushes the NFT Theme screen.
 */

import React, { useMemo } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Switch } from 'react-native';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Image } from 'expo-image';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { SettingsStackParamList } from '@/navigation/AppNavigator';
import { Theme, ThemeMode } from '@/constants/themes';
import {
  EdgeInsets,
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import { useTheme } from '@/contexts/ThemeContext';
import { safeDappText } from '@/utils/dappText';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';

interface ThemeItemProps {
  themeValue: ThemeMode;
  label: string;
  isSelected: boolean;
  onSelect: (theme: ThemeMode) => void;
  theme: Theme;
  styles: ReturnType<typeof createStyles>;
}

const THEME_OPTIONS: readonly {
  label: string;
  value: ThemeMode;
}[] = [
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
  { label: 'System Default', value: 'system' },
];

const ThemeItem: React.FC<ThemeItemProps> = ({
  themeValue,
  label,
  isSelected,
  onSelect,
  theme,
  styles,
}) => {
  return (
    <TouchableOpacity
      style={[styles.themeItem, isSelected && styles.selectedThemeItem]}
      onPress={() => onSelect(themeValue)}
    >
      <View style={styles.themeItemContent}>
        {/* Theme Icon */}
        <View style={styles.themeIcon}>
          <Ionicons
            name={
              themeValue === 'light'
                ? 'sunny'
                : themeValue === 'dark'
                  ? 'moon'
                  : 'phone-portrait'
            }
            size={20}
            color={theme.colors.primaryDark}
          />
        </View>

        {/* Theme Info */}
        <View style={styles.themeInfo}>
          <Text
            style={[styles.themeName, isSelected && styles.selectedThemeText]}
          >
            {label}
          </Text>
        </View>

        {/* Selected Indicator */}
        {isSelected && (
          <Ionicons
            name="checkmark-circle"
            size={24}
            color={theme.colors.primaryDark}
            style={styles.selectedIcon}
          />
        )}
      </View>
    </TouchableOpacity>
  );
};

export default function ThemeSettingsScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<SettingsStackParamList>>();
  const insets = useSafeAreaInsets();
  const {
    theme,
    themeMode,
    setThemeMode,
    nftThemeData,
    nftThemeEnabled,
    setNFTThemeEnabled,
    nftBackgroundEnabled,
    setNFTBackgroundEnabled,
  } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();
  const styles = useMemo(() => createStyles(theme, insets), [theme, insets]);

  const handleNFTToggle = async (enabled: boolean) => {
    await setNFTThemeEnabled(enabled);
  };

  const handleNFTButtonPress = () => {
    navigation.navigate('NFTThemeSettings');
  };

  const handleBackgroundToggle = async (value: boolean) => {
    try {
      await setNFTBackgroundEnabled(value);
    } catch (error) {
      console.error('Failed to toggle background:', error);
    }
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="Theme"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={styles.listContainer}
        >
          {/* Base Theme Options */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Base Theme</Text>
            <GlassSurface level={2} style={styles.group}>
              {THEME_OPTIONS.map((option) => (
                <ThemeItem
                  key={option.value}
                  themeValue={option.value}
                  label={option.label}
                  isSelected={option.value === themeMode}
                  onSelect={setThemeMode}
                  theme={theme}
                  styles={styles}
                />
              ))}
            </GlassSurface>
          </View>

          {/* NFT Theme Section */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>NFT Theme</Text>

            {/* NFT Toggle with integrated content */}
            <GlassSurface level={2} style={styles.group}>
              {/* Main toggle row */}
              <View style={styles.nftToggleContainer}>
                <View style={styles.nftToggleContent}>
                  {nftThemeData?.imageUrl && (
                    <Image
                      source={{ uri: nftThemeData.imageUrl }}
                      style={styles.nftPreview}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      recyclingKey={nftThemeData.imageUrl}
                    />
                  )}
                  <View style={styles.nftToggleInfo}>
                    <Text style={styles.nftToggleLabel}>
                      {safeDappText(nftThemeData?.nftName) || 'Use NFT Theme'}
                    </Text>
                    {nftThemeData && (
                      <Text style={styles.nftToggleSubtext}>
                        {nftThemeData.contractId}:{nftThemeData.tokenId}
                      </Text>
                    )}
                  </View>
                </View>
                <Switch
                  hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
                  value={nftThemeEnabled}
                  onValueChange={handleNFTToggle}
                  trackColor={{
                    false: theme.colors.border,
                    true: theme.colors.primary,
                  }}
                  thumbColor={theme.colors.buttonText}
                />
              </View>

              {/* Expanded options when enabled */}
              {nftThemeEnabled && (
                <View style={styles.nftExpandedContent}>
                  {/* Change NFT Button */}
                  <TouchableOpacity
                    style={styles.changeNFTButton}
                    onPress={handleNFTButtonPress}
                  >
                    <Ionicons
                      name="images-outline"
                      size={18}
                      color={theme.colors.primaryDark}
                    />
                    <Text style={styles.changeNFTButtonText}>
                      {nftThemeData ? 'Change NFT' : 'Select NFT'}
                    </Text>
                    <Ionicons
                      name="chevron-forward"
                      size={18}
                      color={theme.colors.textMuted}
                    />
                  </TouchableOpacity>

                  {/* Theme Options - Only show if NFT is selected */}
                  {nftThemeData && (
                    <>
                      {/* Divider */}
                      <View style={styles.divider} />

                      {/* Background Image Toggle */}
                      <View style={styles.optionRow}>
                        <View style={styles.optionLabel}>
                          <Ionicons
                            name="image"
                            size={18}
                            color={theme.colors.textSecondary}
                          />
                          <Text style={styles.optionText}>
                            Show Background Image
                          </Text>
                        </View>
                        <Switch
                          hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
                          value={nftBackgroundEnabled}
                          onValueChange={handleBackgroundToggle}
                          trackColor={{
                            false: theme.colors.border,
                            true: theme.colors.primary,
                          }}
                          thumbColor={theme.colors.buttonText}
                        />
                      </View>
                    </>
                  )}
                </View>
              )}
            </GlassSurface>
          </View>
        </Animated.ScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme, insets: EdgeInsets) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
    },
    listContainer: {
      paddingTop: 16,
      paddingBottom: 16 + insets.bottom,
    },
    section: { marginBottom: theme.spacing.lg },
    sectionTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      marginHorizontal: theme.spacing.lg,
    },
    themeItem: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 12,
    },
    selectedThemeItem: { backgroundColor: theme.colors.surfacePressed },
    themeItemContent: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    themeIcon: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primaryLight,
      marginRight: 12,
    },
    themeInfo: {
      flex: 1,
    },
    themeName: {
      ...theme.typography.body,
      fontWeight: '600',
      color: theme.colors.text,
    },
    selectedThemeText: {
      color: theme.colors.primaryDark,
    },
    selectedIcon: {
      marginTop: 4,
    },
    group: {
      marginHorizontal: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    nftToggleContainer: {
      padding: 16,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    nftToggleContent: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
    },
    nftPreview: {
      width: 40,
      height: 40,
      borderRadius: 20,
      marginRight: 12,
    },
    nftToggleInfo: {
      flex: 1,
    },
    nftToggleLabel: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
    },
    nftToggleSubtext: {
      fontSize: 12,
      color: theme.colors.textMuted,
      marginTop: 2,
    },
    nftExpandedContent: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.borderLight,
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 16,
      gap: 12,
    },
    changeNFTButton: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      paddingHorizontal: 12,
      backgroundColor: theme.colors.primaryLight,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    changeNFTButtonText: {
      flex: 1,
      fontSize: 15,
      fontWeight: '500',
      color: theme.colors.primaryDark,
      marginLeft: 8,
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.colors.borderLight,
      marginVertical: 4,
    },
    optionRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: 8,
    },
    optionLabel: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    optionText: { flexShrink: 1, fontSize: 15, color: theme.colors.text },
  });
