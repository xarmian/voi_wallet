import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { NFTBackground } from '@/components/common/NFTBackground';
import { NETWORK_REGISTRY } from '@/services/network/config';
import React, { useRef, useEffect } from 'react';
import { StyleSheet, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRoute, RouteProp } from '@react-navigation/native';
import type { MainTabParamList } from '@/navigation/AppNavigator';
import { useTheme } from '@/contexts/ThemeContext';
import ThemedWebView, {
  ThemedWebViewRef,
} from '@/components/common/ThemedWebView';
import { redactSensitiveForLog } from '@/utils/logRedaction';
import { CapabilityGate } from '@/components/network/CapabilityGate';

const DISCOVER_BASE_URL =
  NETWORK_REGISTRY.find((cfg) => cfg.capabilities.discover)?.capabilities
    .discover?.url ?? '';

type DiscoverScreenRouteProp = RouteProp<MainTabParamList, 'Discover'>;

/** Discover is one network's: on another the tab shows only a notice. */
export default function DiscoverScreen() {
  return (
    <CapabilityGate capability="discover" title="Discover">
      <Discover />
    </CapabilityGate>
  );
}

function Discover() {
  const tabBar = useTabBarLayout();
  const route = useRoute<DiscoverScreenRouteProp>();
  const webViewRef = useRef<ThemedWebViewRef>(null);
  const { theme } = useTheme();

  const getDiscoverUrl = () => {
    const params = new URLSearchParams({
      theme: theme.mode,
      os: Platform.OS,
    });
    return `${DISCOVER_BASE_URL}?${params.toString()}`;
  };

  // Handle reload when tab is pressed while already on Discover page
  useEffect(() => {
    if (route.params?.reload && webViewRef.current) {
      // Navigate back to the original URL instead of just reloading
      webViewRef.current.injectJavaScript(
        `window.location.href = '${getDiscoverUrl()}';`
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload handler keyed on route.params.reload/theme.mode; getDiscoverUrl is read at that commit.
  }, [route.params?.reload, theme.mode]);

  return (
    <NFTBackground>
      <SafeAreaView style={[styles.container, tabBar.aboveBar]} edges={['top']}>
        <ThemedWebView
          ref={webViewRef}
          source={{ uri: getDiscoverUrl() }}
          style={styles.webview}
          loadingText="Loading Discover..."
          onLoadError={(errorDescription) => {
            console.error(
              'Discover page loading error:',
              redactSensitiveForLog(errorDescription)
            );
          }}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          allowsInlineMediaPlayback={true}
          mediaPlaybackRequiresUserAction={false}
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  webview: {
    flex: 1,
  },
});
