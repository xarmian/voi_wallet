import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { NFTBackground } from '@/components/common/NFTBackground';
import { useCurrentNetworkConfig } from '@/store/networkStore';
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

type DiscoverScreenRouteProp = RouteProp<MainTabParamList, 'Discover'>;

/** Networks without Discover show a notice in the tab. */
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

  const baseUrl = useCurrentNetworkConfig().capabilities.discover?.url ?? '';
  const params = new URLSearchParams({ theme: theme.mode, os: Platform.OS });
  const discoverUrl = `${baseUrl}?${params.toString()}`;

  // Handle reload when tab is pressed while already on Discover page
  useEffect(() => {
    if (route.params?.reload && webViewRef.current) {
      // Navigate back to the original URL instead of just reloading
      webViewRef.current.injectJavaScript(
        `window.location.href = '${discoverUrl}';`
      );
    }
  }, [route.params?.reload, discoverUrl]);

  return (
    <NFTBackground>
      <SafeAreaView style={[styles.container, tabBar.aboveBar]} edges={['top']}>
        <ThemedWebView
          ref={webViewRef}
          source={{ uri: discoverUrl }}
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
