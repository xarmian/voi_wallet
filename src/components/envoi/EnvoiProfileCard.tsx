import { useContentWidth } from '@/hooks/useContentWidth';
import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Linking,
  Alert,
} from 'react-native';
import { Image } from 'expo-image';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@/components/common/Ionicons';
import { formatAddress } from '@/utils/address';
import { EnvoiNameInfo } from '@/services/envoi';
import {
  ROW_ITEM,
  WRAPPED_ROW_ITEM,
  useEnlargedText,
  wordFitMultiplier,
} from '@/hooks/useEnlargedText';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { GroupAvatar } from '@/components/social/GroupAvatar';
import AccountAvatar from '@/components/account/AccountAvatar';
import { GlassCard } from '@/components/common/GlassCard';
import { useTheme } from '@/contexts/ThemeContext';
import { useWalletStore } from '@/store/walletStore';
import { noteSelfOpenedLink } from '@/services/walletconnect/returnToDapp';
import {
  FALCON_COPY_BLOCKED_TITLE,
  falconAddressCopyRefusal,
  walletAccountAt,
} from '@/services/wallet/falconAddressCopy';

interface EnvoiProfileCardProps {
  address: string;
  name?: string;
  group?: { name: string };
  caution?: string;
  envoiProfile?: EnvoiNameInfo | null;
  isLoading?: boolean;
  title?: string;
  showVerifiedBadge?: boolean;
  lookupAvatar?: boolean;
  embedded?: boolean;
  showFullAddress?: boolean;
}

// Social network logos keep their brand colors in both themes.
const SOCIAL_BRAND_COLORS = {
  twitter: '#1DA1F2',
  discord: '#5865F2',
  telegram: '#0088CC',
  linkedin: '#0A66C2',
  instagram: '#E4405F',
  youtube: '#FF0000',
  reddit: '#FF4500',
  facebook: '#1877F2',
} as const;

interface SocialLinkProps {
  platform: string;
  url: string;
}

// Clean username by removing spaces and invalid characters
const cleanUsername = (username: string): string => {
  return username.trim().replace(/[^a-zA-Z0-9._-]/g, '');
};

// Build social media URL from platform and username/ID
const buildSocialUrl = (platform: string, value: string): string => {
  const cleanedValue = cleanUsername(value);

  // If it's already a full URL, return as-is
  if (value.startsWith('http://') || value.startsWith('https://')) {
    return value;
  }

  // Handle different platform formats
  switch (platform.toLowerCase()) {
    case 'com.twitter':
    case 'twitter':
      return `https://x.com/${cleanedValue}`;
    case 'com.github':
    case 'github':
      return `https://github.com/${cleanedValue}`;
    case 'com.instagram':
    case 'instagram':
      return `https://instagram.com/${cleanedValue}`;
    case 'com.linkedin':
    case 'linkedin':
      return `https://linkedin.com/in/${cleanedValue}`;
    case 'com.telegram':
    case 'telegram':
      return `https://t.me/${cleanedValue}`;
    case 'com.youtube':
    case 'youtube':
      return `https://youtube.com/@${cleanedValue}`;
    case 'com.tiktok':
    case 'tiktok':
      return `https://tiktok.com/@${cleanedValue}`;
    case 'com.reddit':
    case 'reddit':
      return `https://reddit.com/u/${cleanedValue}`;
    case 'com.facebook':
    case 'facebook':
      return `https://facebook.com/${cleanedValue}`;
    case 'com.discord':
    case 'discord':
      // Discord handles are more complex, assume it's a username
      return `https://discord.com/users/${cleanedValue}`;
    case 'url':
    case 'website':
    case 'homepage':
      // For general URLs, add https if not present
      if (!value.startsWith('http')) {
        return `https://${value}`;
      }
      return value;
    default:
      // Return empty string for unsupported platforms
      return '';
  }
};

const SocialLinkButton: React.FC<SocialLinkProps> = ({ platform, url }) => {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const handlePress = () => {
    // A profile's link can be a wallet link; if the OS hands it back, it came
    // from this wallet, not from another app.
    noteSelfOpenedLink(url);
    Linking.openURL(url).catch((err) => {
      console.error('Failed to open URL:', err);
      Alert.alert('Error', 'Unable to open this link.');
    });
  };

  const getIcon = () => {
    const normalizedPlatform = platform.toLowerCase();

    if (
      normalizedPlatform.includes('twitter') ||
      normalizedPlatform.includes('x.com')
    ) {
      return 'logo-x'; // Use X logo instead of Twitter
    }
    if (normalizedPlatform.includes('discord')) {
      return 'logo-discord';
    }
    if (normalizedPlatform.includes('telegram')) {
      return 'send';
    }
    if (normalizedPlatform.includes('github')) {
      return 'logo-github';
    }
    if (normalizedPlatform.includes('linkedin')) {
      return 'logo-linkedin';
    }
    if (normalizedPlatform.includes('instagram')) {
      return 'logo-instagram';
    }
    if (normalizedPlatform.includes('youtube')) {
      return 'logo-youtube';
    }
    if (normalizedPlatform.includes('tiktok')) {
      return 'musical-notes';
    }
    if (normalizedPlatform.includes('reddit')) {
      return 'logo-reddit';
    }
    if (normalizedPlatform.includes('facebook')) {
      return 'logo-facebook';
    }
    if (
      normalizedPlatform.includes('url') ||
      normalizedPlatform.includes('website') ||
      normalizedPlatform.includes('web') ||
      normalizedPlatform.includes('homepage')
    ) {
      return 'globe';
    }

    // Default to link icon
    return 'link';
  };

  // Social-network brand colours below are deliberately literal: they identify
  // third-party services and must not shift with the app/NFT palette.
  const getColor = () => {
    const normalizedPlatform = platform.toLowerCase();

    if (
      normalizedPlatform.includes('twitter') ||
      normalizedPlatform.includes('x.com')
    ) {
      return SOCIAL_BRAND_COLORS.twitter;
    }
    if (normalizedPlatform.includes('discord')) {
      return SOCIAL_BRAND_COLORS.discord;
    }
    if (normalizedPlatform.includes('telegram')) {
      return SOCIAL_BRAND_COLORS.telegram;
    }
    if (normalizedPlatform.includes('github')) {
      return themeColors.text; // Use theme text color for better visibility
    }
    if (normalizedPlatform.includes('linkedin')) {
      return SOCIAL_BRAND_COLORS.linkedin;
    }
    if (normalizedPlatform.includes('instagram')) {
      return SOCIAL_BRAND_COLORS.instagram;
    }
    if (normalizedPlatform.includes('youtube')) {
      return SOCIAL_BRAND_COLORS.youtube;
    }
    if (normalizedPlatform.includes('reddit')) {
      return SOCIAL_BRAND_COLORS.reddit;
    }
    if (normalizedPlatform.includes('facebook')) {
      return SOCIAL_BRAND_COLORS.facebook;
    }

    return themeColors.primary;
  };

  return (
    <TouchableOpacity
      style={[styles.socialButton, { borderColor: getColor() }]}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={`Open ${platform.replace(/^com\./i, '')} link`}
    >
      <Ionicons name={getIcon() as any} size={18} color={getColor()} />
    </TouchableOpacity>
  );
};

export default function EnvoiProfileCard({
  address,
  name,
  group,
  caution,
  envoiProfile,
  isLoading = false,
  title = 'Sending to',
  showVerifiedBadge = true,
  lookupAvatar = true,
  embedded = false,
  showFullAddress = false,
}: EnvoiProfileCardProps) {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();
  const { theme } = useTheme();
  const columnWidth = useContentWidth();
  const enlarged = useEnlargedText();
  const walletAccounts = useWalletStore((state) => state.wallet?.accounts);
  const displayName = group?.name ?? (envoiProfile?.name || name);
  const headingLabel =
    displayName || (showFullAddress ? 'Recipient address' : undefined);
  const bio = envoiProfile?.bio;
  // The width of the card's content: the column less, on each side, the
  // padding of the screen (spacing.md at most), of the card (spacing.lg) and
  // of the glass card's content (spacing.md).
  const contentWidth =
    columnWidth - 2 * (2 * theme.spacing.md + theme.spacing.lg);
  const socialLinks = envoiProfile?.socialLinks;

  const renderBio = () => {
    if (!bio || bio.trim().length === 0) {
      return null;
    }

    return (
      <View style={styles.bioContainer}>
        <Text style={styles.bioText}>{bio}</Text>
      </View>
    );
  };

  const renderSocialLinks = () => {
    if (!socialLinks || Object.keys(socialLinks).length === 0) {
      return null;
    }

    // Filter out non-social metadata and build proper URLs
    const validLinks = Object.entries(socialLinks)
      .filter(([key, value]) => {
        // Skip avatar, bio, location, and other non-social metadata
        if (
          key === 'avatar' ||
          key === 'bio' ||
          key === 'location' ||
          !value ||
          typeof value !== 'string' ||
          value.trim().length === 0
        ) {
          return false;
        }
        return true;
      })
      .map(([platform, value]) => ({
        platform,
        url: buildSocialUrl(platform, value),
      }))
      .filter(({ url }) => url !== '') // Only keep known platforms with valid URLs
      .slice(0, 5); // Limit to 5 social links to avoid overflow

    if (validLinks.length === 0) {
      return null;
    }

    return (
      <View style={styles.socialLinksContainer}>
        <Text style={styles.socialLinksTitle}>Social Links</Text>
        <View style={styles.socialLinksRow}>
          {validLinks.map(({ platform, url }, index) => (
            <SocialLinkButton
              key={`${platform}-${index}`}
              platform={platform}
              url={url}
            />
          ))}
        </View>
      </View>
    );
  };

  const copyAddressToClipboard = async () => {
    try {
      // One of this wallet's post-quantum addresses is copied only once its
      // key check passes; any other address is copied as before.
      const own = walletAccountAt(walletAccounts, address);
      const refusal = own ? await falconAddressCopyRefusal(own) : null;
      if (refusal) {
        Alert.alert(FALCON_COPY_BLOCKED_TITLE, refusal);
        return;
      }
      await Clipboard.setStringAsync(address);
      Alert.alert('Copied', 'Address copied to clipboard');
    } catch (error) {
      console.error('Failed to copy address:', error);
      Alert.alert('Error', 'Failed to copy address');
    }
  };

  const content = (
    <>
      {title && <Text style={styles.title}>{title}</Text>}

      <View
        style={[
          styles.profileContainer,
          enlarged && styles.profileContainerWrapped,
        ]}
      >
        <View style={styles.avatarContainer}>
          {group ? (
            <GroupAvatar address={address} size={64} />
          ) : envoiProfile?.avatar ? (
            <Image
              source={{ uri: envoiProfile.avatar }}
              style={styles.avatarImage}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={envoiProfile.avatar}
            />
          ) : (
            <AccountAvatar
              address={address}
              size={64}
              useEnvoiAvatar={lookupAvatar}
              fallbackToGenerated={true}
              showActiveIndicator={false}
              showRekeyIndicator={false}
            />
          )}
        </View>

        <View style={enlarged ? WRAPPED_ROW_ITEM : ROW_ITEM}>
          <Text
            style={styles.profileName}
            // Keep words whole. A shortened address can break anywhere.
            maxFontSizeMultiplier={
              enlarged && headingLabel
                ? wordFitMultiplier(headingLabel, 20, contentWidth)
                : undefined
            }
          >
            {headingLabel || formatAddress(address)}
          </Text>

          {group && (
            <View style={styles.groupBadge}>
              <Ionicons
                name="people"
                size={14}
                color={themeColors.buttonText}
              />
              <Text style={styles.groupBadgeText}>Group</Text>
            </View>
          )}

          <TouchableOpacity
            onPress={copyAddressToClipboard}
            style={styles.addressContainer}
          >
            {/* Not selectable: the system Copy menu would skip the key check
                that copying one of this wallet's addresses can need. */}
            <Text style={styles.profileAddress}>
              {showFullAddress ? address : formatAddress(address)}
            </Text>
            <Ionicons
              name="copy-outline"
              size={14}
              color={themeColors.textSecondary}
            />
          </TouchableOpacity>
        </View>
      </View>

      {caution && (
        <View style={styles.caution}>
          <Ionicons
            name="alert-circle-outline"
            size={18}
            color={themeColors.warning}
          />
          <Text style={styles.cautionText}>{caution}</Text>
        </View>
      )}

      {!group && renderBio()}

      {!group && renderSocialLinks()}
    </>
  );

  return embedded ? (
    <View style={styles.embedded}>{content}</View>
  ) : (
    <GlassCard style={styles.container} variant="medium">
      {content}
    </GlassCard>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginBottom: theme.spacing.sm,
    },
    embedded: {
      paddingTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading3,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.sm,
    },
    profileContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
    },
    // Above the default text size a name that doesn't fit beside the avatar
    // moves below it, to the card's full width.
    profileContainerWrapped: {
      flexWrap: 'wrap',
      rowGap: theme.spacing.sm,
    },
    avatarContainer: {
      marginRight: theme.spacing.sm,
    },
    avatar: {
      width: 64,
      height: 64,
      borderRadius: 32,
      backgroundColor: theme.colors.surfaceElevated,
    },
    profileName: {
      fontSize: 20,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.xs,
    },
    groupBadge: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      marginBottom: theme.spacing.xs,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.colors.primary,
    },
    groupBadgeText: {
      fontSize: theme.typography.caption.fontSize,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    caution: {
      padding: theme.spacing.sm,
      backgroundColor: theme.colors.warningLight,
      borderRadius: theme.borderRadius.md,
      flexDirection: 'row',
      gap: theme.spacing.xs,
      marginTop: theme.spacing.sm,
    },
    cautionText: {
      flex: 1,
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.warning,
    },
    profileAddress: {
      flexShrink: 1,
      fontSize: 14,
      color: theme.colors.textSecondary,
      fontFamily: 'monospace',
      marginBottom: theme.spacing.xs,
    },
    verifiedBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    verifiedText: {
      fontSize: 12,
      color: theme.colors.success,
      fontWeight: '500',
    },
    addressContainer: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    socialLinksContainer: {
      marginTop: theme.spacing.sm,
      paddingTop: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    socialLinksTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.sm,
    },
    socialLinksRow: {
      flexWrap: 'wrap',
      flexDirection: 'row',
      gap: theme.spacing.sm,
    },
    socialButton: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.lg,
      borderWidth: 1.5,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.colors.surfaceElevated,
    },
    bioContainer: {
      marginTop: theme.spacing.sm,
      paddingTop: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    bioText: {
      fontSize: 14,
      color: theme.colors.text,
      lineHeight: 20,
    },
    avatarImage: {
      width: 64,
      height: 64,
      borderRadius: 32,
      backgroundColor: theme.colors.surfaceElevated,
    },
  });
