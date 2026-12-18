import { GlassSurface } from '@/components/common/GlassSurface';
import React, {
  useState,
  useRef,
  useImperativeHandle,
  forwardRef,
  useMemo,
  useCallback,
  useEffect,
  useLayoutEffect,
} from 'react';
import { Alert, View, Text, StyleSheet, Platform, Linking } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { noteSelfOpenedLink } from '@/services/walletconnect/returnToDapp';

/** Every navigation reaches handleShouldStartLoadWithRequest. */
const ALL_ORIGINS = ['*'];

const mountedWebViews = new Set<() => Promise<void>>();

registerWipeReset('webviews', () => {
  if (mountedWebViews.size === 0) return;
  return Promise.all([...mountedWebViews].map((retire) => retire()));
});

// Conditionally import WebView - it doesn't work on web
let WebView: any = null;
if (Platform.OS !== 'web') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- platform-guarded (Platform.OS !== 'web'): react-native-webview has no web build, so a static import would break the web bundle. require() defers the load to native only.
  const webviewModule = require('react-native-webview');
  WebView = webviewModule.WebView;
}

/**
 * True when react-native-webview's default whitelist (`http://*`, `https://*`
 * and `about:blank`) lets `url` through. Mirrors the library's extractOrigin
 * and pattern matching (WebViewShared.tsx), which it does not export: a URL
 * that fails here is one the library would have opened itself, without the
 * wallet's handler seeing it.
 */
export function passesDefaultWhitelist(url: string): boolean {
  const match = /^[A-Za-z][A-Za-z0-9+\-.]+:(\/\/)?[^/]*/.exec(url);
  const origin = match === null ? '' : match[0];
  return (
    /^about:blank/.test(origin) ||
    /^http:\/\/.*/.test(origin) ||
    /^https:\/\/.*/.test(origin)
  );
}

/** Fixed text: a `wc:` link carries its pairing key, so it is never printed. */
const EXTERNAL_LINK_WARNING = '[ThemedWebView] Could not open a link';

// Cross-platform alert helper
const showAlert = (title: string, message: string) => {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n\n${message}`);
  } else {
    Alert.alert(title, message, [{ text: 'OK' }]);
  }
};

export interface ThemedWebViewRef {
  reload: () => void;
  goBack: () => void;
  goForward: () => void;
  injectJavaScript: (script: string) => void;
  resetLoadingState: () => void; // Reset to show loading on next navigation
}

interface ThemedWebViewProps {
  source?: { uri: string } | { html: string };
  style?: any;
  loadingIcon?: keyof typeof Ionicons.glyphMap;
  loadingText?: string;
  onLoadError?: (errorDescription: string) => void;
  showDefaultErrorAlert?: boolean;
  showLoadingOnlyOnce?: boolean; // Only show loading on initial load, not on subsequent navigations
  onLoadStart?: (event: any) => void;
  onLoadEnd?: (event: any) => void;
  onError?: (event: any) => void;
  onShouldStartLoadWithRequest?: (request: any) => boolean;
  contentInset?: {
    top?: number;
    left?: number;
    right?: number;
    bottom?: number;
  };
  contentInsetAdjustmentBehavior?: string;
  // Additional props passed through to the native WebView.
  // Declared explicitly (rather than via a `[key: string]: any` index
  // signature) so that the typed callback props above — notably
  // `onLoadError` — keep their parameter types at call sites. A string
  // index signature would widen every attribute's contextual type to
  // `any`, silently dropping `errorDescription`'s `string` type.
  setSupportMultipleWindows?: boolean;
  refreshControl?: React.ReactElement;
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  allowsInlineMediaPlayback?: boolean;
  mediaPlaybackRequiresUserAction?: boolean;
}

const ThemedWebView = forwardRef<ThemedWebViewRef, ThemedWebViewProps>(
  (
    {
      loadingIcon = 'globe-outline',
      loadingText = 'Loading...',
      onLoadError,
      showDefaultErrorAlert = true,
      showLoadingOnlyOnce = false,
      onLoadStart,
      onLoadEnd,
      onError,
      style,
      contentInset,
      contentInsetAdjustmentBehavior,
      source,
      onShouldStartLoadWithRequest: customShouldStartLoadWithRequest,
      ...restWebViewProps
    },
    ref
  ) => {
    const [capturedEpoch] = useState(() => wipeEpoch());
    const [retiredByReset, setRetiredByReset] = useState(false);
    // The WebView renders only once this instance is registered for the wipe
    // reset, so every render that could mount one is visible to a wipe.
    const [registered, setRegistered] = useState(false);
    const retired = retiredByReset || wipedSince(capturedEpoch);
    const retirementCommitted = useRef(false);
    const retirementWaiters = useRef<(() => void)[]>([]);

    // A wipe that started after the first render, before this commit, retires
    // the instance at once.
    useLayoutEffect(() => {
      if (wipedSince(capturedEpoch)) setRetiredByReset(true);
      const waiters = retirementWaiters.current;
      const retire = () =>
        new Promise<void>((resolve) => {
          if (retirementCommitted.current) {
            resolve();
          } else {
            waiters.push(resolve);
            setRetiredByReset(true);
          }
        });
      mountedWebViews.add(retire);
      setRegistered(true);
      return () => {
        mountedWebViews.delete(retire);
        waiters.splice(0).forEach((resolve) => resolve());
      };
    }, [capturedEpoch]);

    // A reset finishes only after the render without web content commits.
    useEffect(() => {
      retirementCommitted.current = retired;
      if (retired) {
        retirementWaiters.current.splice(0).forEach((resolve) => resolve());
      }
    }, [retired]);

    const [isLoading, setIsLoading] = useState(true);
    const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
    const [initialUrl, setInitialUrl] = useState<string | null>(null);
    const webViewRef = useRef<any>(null);
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const allowedOriginsRef = useRef<Set<string>>(new Set());
    const sourceUri = useMemo(() => {
      if (source && typeof source === 'object' && 'uri' in source) {
        return typeof source.uri === 'string' ? source.uri : null;
      }
      return null;
    }, [source]);
    const sourceUriRef = useRef<string | null>(null);
    sourceUriRef.current = sourceUri ?? null;
    const { theme } = useTheme();
    const insets = useSafeAreaInsets();

    const recordAllowedOrigin = (url: string | null | undefined) => {
      if (!url) {
        return;
      }
      try {
        const origin = new URL(url).origin;
        if (origin) {
          allowedOriginsRef.current.add(origin);
        }
      } catch {
        // Ignore invalid URLs (e.g., mailto:, about:blank)
      }
    };

    // Track the origin of the provided source URI so that navigations to the
    // same host remain in the WebView (e.g., account changes on the buy tab).
    if (sourceUri) {
      recordAllowedOrigin(sourceUri);
    }

    const resolvedContentInset = useMemo(() => {
      if (Platform.OS !== 'ios') {
        return contentInset;
      }

      const bottomInset = Math.max(contentInset?.bottom ?? 0, insets.bottom);

      if (!bottomInset && contentInset === undefined) {
        return undefined;
      }

      return {
        top: contentInset?.top ?? 0,
        left: contentInset?.left ?? 0,
        right: contentInset?.right ?? 0,
        bottom: bottomInset,
      };
    }, [contentInset, insets.bottom]);

    const resolvedContentInsetAdjustmentBehavior =
      contentInsetAdjustmentBehavior ??
      (Platform.OS === 'ios' ? 'automatic' : undefined);

    // Expose WebView methods to parent components
    useImperativeHandle(ref, () => ({
      reload: () => {
        if (Platform.OS === 'web') {
          if (iframeRef.current) {
            iframeRef.current.src = iframeRef.current.src;
          }
        } else {
          webViewRef.current?.reload();
        }
      },
      goBack: () => {
        if (Platform.OS === 'web') {
          try {
            iframeRef.current?.contentWindow?.history.back();
          } catch {
            // Cross-origin restrictions may prevent this
          }
        } else {
          webViewRef.current?.goBack();
        }
      },
      goForward: () => {
        if (Platform.OS === 'web') {
          try {
            iframeRef.current?.contentWindow?.history.forward();
          } catch {
            // Cross-origin restrictions may prevent this
          }
        } else {
          webViewRef.current?.goForward();
        }
      },
      injectJavaScript: (script: string) => {
        if (Platform.OS === 'web') {
          try {
            (iframeRef.current?.contentWindow as any)?.eval(script);
          } catch {
            // Cross-origin restrictions may prevent this
            console.warn(
              'Cannot inject JavaScript into iframe due to cross-origin restrictions'
            );
          }
        } else {
          webViewRef.current?.injectJavaScript(script);
        }
      },
      resetLoadingState: () => {
        setHasLoadedOnce(false);
        setIsLoading(true);
      },
    }));

    const handleLoadStart = (event: any) => {
      // Store the initial URL on first load
      const eventUrl = event?.nativeEvent?.url;
      if (!initialUrl && eventUrl) {
        setInitialUrl(eventUrl);
      }
      recordAllowedOrigin(eventUrl);
      // Only show loading if we haven't loaded once yet, or if showLoadingOnlyOnce is false
      if (!showLoadingOnlyOnce || !hasLoadedOnce) {
        setIsLoading(true);
      }
      onLoadStart?.(event);
    };

    const handleShouldStartLoadWithRequest = (request: any) => {
      const requestUrl = request?.url;
      if (typeof requestUrl !== 'string') {
        return false;
      }
      // The WebView passes every navigation here (originWhitelist ['*']).
      // One the library's default whitelist would have stopped is handled as
      // the library did, before any other check, and recorded first: the OS
      // may hand a wallet link straight back, and it came from this wallet.
      if (!passesDefaultWhitelist(requestUrl)) {
        noteSelfOpenedLink(requestUrl);
        Linking.canOpenURL(requestUrl)
          .then((supported) => {
            if (supported) {
              return Linking.openURL(requestUrl);
            }
            console.warn(EXTERNAL_LINK_WARNING);
            return undefined;
          })
          .catch(() => {
            console.warn(EXTERNAL_LINK_WARNING);
          });
        return false;
      }

      const customResult = customShouldStartLoadWithRequest
        ? customShouldStartLoadWithRequest(request)
        : undefined;

      if (customResult === false) {
        return false;
      }

      const { url } = request;
      if (!url) {
        return false;
      }

      // Allow the initial load or any navigation that matches the current source
      if (!initialUrl || url === initialUrl || url === sourceUriRef.current) {
        return true;
      }

      // Allow sub-frame/resource requests
      if (request.isMainFrame === false) {
        return true;
      }
      if (request.mainDocumentURL && request.mainDocumentURL !== url) {
        return true;
      }

      // Allow navigations that stay on a known origin
      let isAllowedOrigin = false;
      try {
        const origin = new URL(url).origin;
        isAllowedOrigin = allowedOriginsRef.current.has(origin);
      } catch {
        // Non-http(s) schemes (mailto:, tel:, etc.) fall back to external handling
      }

      if (isAllowedOrigin) {
        return true;
      }

      // If the custom handler explicitly allowed the navigation, honor it
      if (customResult === true) {
        return true;
      }

      // Open external links in system browser. The OS may hand a wallet link
      // straight back; it came from this wallet, not from another app.
      noteSelfOpenedLink(url);
      // Fixed text only: the error names the URL, which can carry a
      // WalletConnect pairing key.
      Linking.openURL(url).catch(() => {
        console.warn(EXTERNAL_LINK_WARNING);
      });
      return false;
    };

    const handleLoadEnd = (event: any) => {
      setIsLoading(false);
      setHasLoadedOnce(true);
      onLoadEnd?.(event);
    };

    const handleError = (syntheticEvent: any) => {
      const { nativeEvent } = syntheticEvent;
      setIsLoading(false);

      // Call custom error handler if provided
      const errorDescription = nativeEvent?.description || 'Unknown error';
      onLoadError?.(errorDescription);

      // Show default error alert if enabled
      if (showDefaultErrorAlert) {
        showAlert('Loading Error', `Unable to load page: ${errorDescription}`);
      }

      // Call original onError handler
      onError?.(syntheticEvent);
    };

    // Handle iframe load for web
    const handleIframeLoad = useCallback(() => {
      setIsLoading(false);
      setHasLoadedOnce(true);
      onLoadEnd?.({});
    }, [onLoadEnd]);

    const handleIframeError = useCallback(() => {
      setIsLoading(false);
      onLoadError?.('Failed to load page');
      if (showDefaultErrorAlert) {
        showAlert('Loading Error', 'Unable to load page');
      }
      onError?.({ nativeEvent: { description: 'Failed to load page' } });
    }, [onLoadError, showDefaultErrorAlert, onError]);

    // Get the URL from source
    const url = useMemo(() => {
      if (source && typeof source === 'object' && 'uri' in source) {
        return source.uri;
      }
      return null;
    }, [source]);

    // Render loading state
    const renderLoading = () => (
      <View style={styles.loadingContainer}>
        <GlassSurface
          level={2}
          noBlur
          fill={theme.colors.surfaceElevated}
          style={{
            borderRadius: theme.borderRadius.xl,
            padding: theme.spacing.xl,
            alignItems: 'center',
          }}
        >
          <View
            style={{
              backgroundColor: theme.colors.primaryLight,
              borderRadius: theme.borderRadius.lg,
              padding: theme.spacing.md,
            }}
          >
            <Ionicons
              name={loadingIcon}
              size={40}
              color={theme.colors.primaryDark}
            />
          </View>
          <Text
            style={[
              theme.typography.body,
              styles.loadingText,
              { color: theme.colors.text },
            ]}
          >
            {loadingText}
          </Text>
        </GlassSurface>
      </View>
    );

    if (retired || !registered) return <View style={[styles.webview, style]} />;

    // Web: Use iframe
    if (Platform.OS === 'web') {
      return (
        <View style={[styles.webview, style]}>
          {isLoading && renderLoading()}
          {url && (
            <iframe
              ref={iframeRef as any}
              src={url}
              style={{
                flex: 1,
                width: '100%',
                height: '100%',
                border: 'none',
                display: isLoading ? 'none' : 'block',
              }}
              onLoad={handleIframeLoad}
              onError={handleIframeError}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
            />
          )}
        </View>
      );
    }

    // Native: Use WebView
    return (
      <>
        {isLoading && renderLoading()}
        <WebView
          ref={webViewRef}
          {...restWebViewProps}
          source={source}
          style={[styles.webview, isLoading && styles.hiddenWebView, style]}
          contentInset={resolvedContentInset}
          contentInsetAdjustmentBehavior={
            resolvedContentInsetAdjustmentBehavior
          }
          onLoadStart={handleLoadStart}
          onLoadEnd={handleLoadEnd}
          onError={handleError}
          onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
          originWhitelist={ALL_ORIGINS}
        />
      </>
    );
  }
);

ThemedWebView.displayName = 'ThemedWebView';

const styles = StyleSheet.create({
  webview: {
    flex: 1,
  },
  hiddenWebView: {
    opacity: 0,
    position: 'absolute',
    top: -1000,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
});

export default ThemedWebView;
