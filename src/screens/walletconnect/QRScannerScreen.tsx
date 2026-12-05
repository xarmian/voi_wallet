import React, { useEffect, useMemo, useRef } from 'react';
import { scopedNavigation } from '@/services/navigation/scopedNavigation';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CommonActions, RouteProp } from '@react-navigation/native';
import algosdk from 'algosdk';

import { RootStackParamList } from '@/navigation/AppNavigator';
import QRScanner from '@/components/walletconnect/QRScanner';
import { isWalletConnectUri } from '@/services/walletconnect/utils';

type QRScannerScreenNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'QRScanner'
>;
type QRScannerScreenRouteProp = RouteProp<RootStackParamList, 'QRScanner'>;

interface Props {
  navigation: QRScannerScreenNavigationProp;
  route: QRScannerScreenRouteProp;
}

const resolveAlgorandAddress = (value: string): string | null => {
  const candidate = value.trim();
  if (!candidate) {
    return null;
  }

  try {
    if (algosdk.isValidAddress(candidate)) {
      return candidate;
    }
  } catch (error) {
    console.error('Address validation failed:', error);
  }

  const upperCandidate = candidate.toUpperCase();
  if (upperCandidate !== candidate) {
    try {
      if (algosdk.isValidAddress(upperCandidate)) {
        return upperCandidate;
      }
    } catch (error) {
      console.error('Uppercase address validation failed:', error);
    }
  }

  return null;
};

export default function QRScannerScreen({ navigation, route }: Props) {
  const scoped = useMemo(
    () => scopedNavigation(navigation, route.key),
    [navigation, route.key]
  );
  const closedRef = useRef(false);
  // Any removal of the scanner closes it, including a swipe-down or hardware
  // back that never calls handleClose, so a late result is ignored.
  useEffect(
    () =>
      navigation.addListener('beforeRemove', () => {
        closedRef.current = true;
      }),
    [navigation]
  );
  const handleClose = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    // Check if we can go back, otherwise navigate to main
    if (navigation.canGoBack()) {
      scoped.goBack();
    } else {
      navigation.navigate('Main', { screen: 'Home' });
    }
  };

  const handleSuccess = async (uri: string) => {
    // A result that arrives after the user closed the scanner (a slow paste,
    // for example) must not change the screen they went back to.
    if (closedRef.current) return;
    const sanitized = uri.trim();
    // The scanner hands back a recipient address or a WalletConnect URI;
    // payment links are opened by the deep link service, never here.
    const resolvedAddress = resolveAlgorandAddress(sanitized);

    if (resolvedAddress) {
      const returnTo = route.params?.returnTo;
      if (returnTo) {
        // Fill in the recipient on the screen that opened the scanner. The
        // merge keeps its request params, so its pick, amount and note stay.
        navigation.dispatch({
          ...CommonActions.setParams({ qrResult: resolvedAddress }),
          source: returnTo.routeKey,
          target: returnTo.navigatorKey,
        });
        handleClose();
        return;
      }

      // No opener (Home): pop the scanner back to the existing Main and open
      // Send there, instead of pushing a second Main above the scanner.
      closedRef.current = true;
      navigation.navigate(
        'Main',
        {
          screen: 'Home',
          params: {
            screen: 'Send',
            params: { qrResult: resolvedAddress },
          },
        },
        { pop: true }
      );
      return;
    }

    // For WalletConnect URIs, don't auto-close - let the WalletConnect flow handle navigation
    // For other URIs, let the deep link service handle them and close the scanner after a delay
    if (isWalletConnectUri(sanitized)) {
      // Don't auto-close for WalletConnect URIs - the session proposal or error screen will handle navigation
      return;
    }

    setTimeout(handleClose, 100);
  };

  return (
    <QRScanner
      onClose={handleClose}
      onSuccess={handleSuccess}
      handBackAddressLinks={Boolean(route.params?.returnTo)}
    />
  );
}
