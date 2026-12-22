import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Linking,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';
import WholeWordText from '@/components/common/WholeWordText';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { NFTBackground } from '@/components/common/NFTBackground';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import * as Application from 'expo-application';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useWallpaperLabelStyle } from '@/hooks/useWallpaperLabelStyle';
import { Theme } from '@/constants/themes';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useUpdateStore } from '@/store/updateStore';

// The social logo uses its brand color in both modes.
const BRAND_COLORS = { twitter: '#1DA1F2' };
const getUpdateInfo = () => {
  if (Updates.updateId && !Updates.isEmbeddedLaunch) {
    const shortId = Updates.updateId.substring(0, 8);
    const date = Updates.createdAt
      ? new Date(Updates.createdAt).toLocaleDateString()
      : null;
    return { type: 'ota' as const, id: shortId, date };
  }
  return {
    type: 'native' as const,
    buildNumber: Application.nativeBuildVersion,
  };
};

export default function AboutScreen() {
  const tabBar = useTabBarLayout();
  const navigation = useNavigation();
  const { scrollY, onScroll } = useHeaderFrost();
  const styles = useThemedStyles(createStyles);
  const labelStyle = useWallpaperLabelStyle();
  const colors = useThemeColors();
  const updateInfo = getUpdateInfo();
  const checkForUpdate = useUpdateStore((state) => state.checkForUpdate);
  const isChecking = useUpdateStore((state) => state.isChecking);

  const handleCheckForUpdates = async () => {
    if (__DEV__) {
      Alert.alert(
        'Development Mode',
        'Update checking is not available in development mode.'
      );
      return;
    }
    await checkForUpdate();
  };

  const openURL = async (url: string, label: string) => {
    try {
      const supported = await Linking.canOpenURL(url);
      if (supported) {
        await Linking.openURL(url);
      } else {
        Alert.alert('Error', `Cannot open ${label}`);
      }
    } catch {
      Alert.alert('Error', `Failed to open ${label}`);
    }
  };

  const handleTwitterPress = () => {
    openURL('https://twitter.com/Voi_Wallet', 'Twitter');
  };

  const handleWebsitePress = () => {
    openURL('https://getvoi.app', 'Website');
  };

  const handleCompanyPress = () => {
    openURL('https://perpetualsoftware.org', 'Perpetual Software website');
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="About"
          showBackButton
          onBackPress={() => navigation.goBack()}
          onAccountSelectorPress={() => {}}
          showAccountSelector={false}
        />

        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={tabBar.content(styles.content)}
        >
          <GlassSurface level={2} style={styles.appInfoSection}>
            <View style={styles.logoContainer}>
              <Image
                source={require('../../../assets/voi_wallet_logo.png')}
                style={styles.logo}
                contentFit="contain"
              />
            </View>

            <WholeWordText style={styles.appName}>Voi Wallet</WholeWordText>
            <Text style={styles.version}>
              Version {Constants.expoConfig?.version || '1.0.0'}
            </Text>
            <Text style={styles.buildInfo}>
              {updateInfo.type === 'ota'
                ? `${updateInfo.id}${updateInfo.date ? ` • ${updateInfo.date}` : ''}`
                : `Build ${updateInfo.buildNumber || ''}`}
            </Text>
            <Text style={styles.description}>
              A secure, decentralized wallet for the Voi Network
            </Text>

            <TouchableOpacity
              style={styles.checkUpdateButton}
              onPress={handleCheckForUpdates}
              disabled={isChecking}
            >
              {isChecking ? (
                <ActivityIndicator
                  size="small"
                  color={styles.checkUpdateText.color}
                />
              ) : (
                <Ionicons
                  name="refresh"
                  size={18}
                  color={styles.checkUpdateText.color}
                />
              )}
              <Text style={styles.checkUpdateText}>
                {isChecking ? 'Checking...' : 'Check for Updates'}
              </Text>
            </TouchableOpacity>
          </GlassSurface>

          <Text style={[styles.sectionTitle, labelStyle]}>Connect With Us</Text>
          <GlassSurface level={2} style={styles.group}>
            <TouchableOpacity
              style={styles.linkItem}
              onPress={handleTwitterPress}
            >
              <View style={styles.tile}>
                <Ionicons
                  name="logo-twitter"
                  size={24}
                  color={BRAND_COLORS.twitter}
                />
              </View>
              <View style={styles.linkTextContainer}>
                <Text style={styles.linkTitle}>Follow us on Twitter</Text>
                <Text style={styles.linkSubtitle}>@Voi_Wallet</Text>
              </View>
              <Ionicons
                name="chevron-forward"
                size={20}
                color={styles.arrow.color}
              />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.linkItem}
              onPress={handleWebsitePress}
            >
              <View style={styles.tile}>
                <Ionicons
                  name="globe-outline"
                  size={24}
                  color={colors.primaryDark}
                />
              </View>
              <View style={styles.linkTextContainer}>
                <Text style={styles.linkTitle}>Visit our website</Text>
                <Text style={styles.linkSubtitle}>getvoi.app</Text>
              </View>
              <Ionicons
                name="chevron-forward"
                size={20}
                color={styles.arrow.color}
              />
            </TouchableOpacity>
          </GlassSurface>

          <Text style={[styles.sectionTitle, labelStyle]}>Developer</Text>
          <GlassSurface level={2} style={styles.group}>
            <TouchableOpacity
              style={styles.linkItem}
              onPress={handleCompanyPress}
            >
              <View style={styles.tile}>
                <Ionicons
                  name="business-outline"
                  size={24}
                  color={colors.textSecondary}
                />
              </View>
              <View style={styles.linkTextContainer}>
                <Text style={styles.linkTitle}>Perpetual Software, LLC</Text>
                <Text style={styles.linkSubtitle}>perpetualsoftware.org</Text>
              </View>
              <Ionicons
                name="chevron-forward"
                size={20}
                color={styles.arrow.color}
              />
            </TouchableOpacity>
          </GlassSurface>

          <View style={styles.footerSection}>
            <Text style={styles.footerText}>Built for Voi Network with ❤️</Text>
          </View>
        </Animated.ScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    content: { padding: theme.spacing.md, paddingBottom: theme.spacing.xxl },
    logoContainer: { alignItems: 'center', marginBottom: theme.spacing.sm },
    logo: { width: 88, height: 88 },
    appInfoSection: {
      alignItems: 'center',
      padding: theme.spacing.lg,
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.lg,
    },
    appName: { ...theme.typography.heading1, color: theme.colors.text },
    version: {
      fontSize: 16,
      color: theme.colors.textSecondary,
      marginBottom: 4,
    },
    buildInfo: {
      fontSize: 14,
      color: theme.colors.textMuted,
      marginBottom: 12,
    },
    description: {
      fontSize: 16,
      color: theme.colors.textMuted,
      textAlign: 'center',
      lineHeight: 22,
      paddingHorizontal: 20,
    },
    checkUpdateButton: {
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
      borderWidth: 1,
      borderColor: theme.colors.glassBorder,
      borderRadius: theme.borderRadius.lg,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
      paddingHorizontal: theme.spacing.md,
      marginTop: theme.spacing.md,
    },
    checkUpdateText: {
      ...theme.typography.body,
      fontWeight: '600',
      color: theme.colors.buttonText,
      marginLeft: theme.spacing.sm,
    },
    group: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.lg,
    },
    tile: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primaryLight,
    },
    sectionTitle: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      marginLeft: theme.spacing.sm,
    },
    linkItem: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 12,
    },
    linkTextContainer: {
      flex: 1,
      marginLeft: 16,
    },
    linkTitle: {
      ...theme.typography.body,
      fontWeight: '600',
      color: theme.colors.text,
    },
    linkSubtitle: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
    },
    arrow: {
      color: theme.colors.textMuted,
    },
    footerSection: {
      alignItems: 'center',
      paddingVertical: 20,
    },
    footerText: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
      textAlign: 'center',
    },
  });
