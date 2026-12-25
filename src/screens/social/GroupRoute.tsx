import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Alert, View, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useFocusEffect,
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteNetworkGate } from '@/components/network/NetworkSwitchPrompt';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { AppLockSignal } from '@/services/secure/appLockState';
import { useActiveAccount } from '@/store/walletStore';
import { useGroupsStore } from '@/store/groupsStore';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { useMessagingSigner } from './useMessagingSigner';
import LedgerPromptHost from '@/components/ledger/LedgerPromptHost';
import { MessagingSignerNotice } from './MessagingSignerNotice';
import { useMessagingSession } from './useMessagingSession';

export type GroupNavigation = NativeStackNavigationProp<FriendsStackParamList>;
export type GroupProps = { group: string; address: string; ready: boolean };
type Props = { title: string; screen: React.ComponentType<GroupProps> };

export function GroupRoute(props: Props) {
  const {
    params: { groupAddress },
  } =
    useRoute<
      RouteProp<
        FriendsStackParamList,
        'GroupChat' | 'GroupInfo' | 'GroupInvite'
      >
    >();
  const Screen = props.screen;
  return (
    <GroupGate key={groupAddress} title={props.title}>
      {(account, ready) => (
        <Screen group={groupAddress} address={account.address} ready={ready} />
      )}
    </GroupGate>
  );
}

type Account = NonNullable<ReturnType<typeof useActiveAccount>>;
interface GateProps {
  title: string;
  children: (account: Account, ready: boolean) => React.ReactNode;
}
export function GroupGate(props: GateProps) {
  const enabled = useIsMessagingEnabled();
  const navigation = useNavigation<GroupNavigation>();
  const account = useActiveAccount();
  const session = useMessagingSession();
  useEffect(() => {
    if (!enabled) navigation.goBack();
  }, [enabled, navigation]);
  if (!enabled || session === null || !account) return null;
  return (
    <RouteNetworkGate
      networkId={messagingNetworkId()}
      title={props.title}
      cancelLabel="Cancel"
    >
      <SignedGroup
        key={session + ':' + account.address}
        {...props}
        account={account}
      />
    </RouteNetworkGate>
  );
}

function SignedGroup({
  title,
  children,
  account,
}: GateProps & { account: Account }) {
  const navigation = useNavigation<GroupNavigation>();
  const signer = useMessagingSigner(account);
  const ready = signer.canUseMessaging;
  return (
    <NFTBackground>
      <SafeAreaView style={styles.fill} edges={['top']}>
        <LedgerPromptHost />
        {!ready && (
          <>
            <UniversalHeader
              title={title}
              showBackButton
              onBackPress={() => navigation.goBack()}
              showAccountSelector={false}
            />
            <MessagingSignerNotice signer={signer} />
          </>
        )}
        <View style={ready ? styles.fill : styles.hidden}>
          {children(account, ready)}
        </View>
      </SafeAreaView>
    </NFTBackground>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
});

const holders = new Map<string, number>();
/** Stops a poll with its last screen: a new one starts before the old one ends. */
export function holdPoll(key: string, stop: () => void) {
  holders.set(key, (holders.get(key) ?? 0) + 1);
  return () => {
    const left = holders.get(key)! - 1;
    if (left) {
      holders.set(key, left);
    } else {
      holders.delete(key);
      stop();
    }
  };
}

/** What the service says went wrong, if it got far enough to know. */
export function statedReason(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return /^Transaction failed:|(Try again|Nothing was sent)\.$/.test(message)
    ? message
    : undefined;
}

export function useGroupRead(
  group: string,
  ready: boolean,
  monitorAlerts = false
) {
  const [completed, setCompleted] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useFocusEffect(
    useCallback(() => {
      if (!ready) return;
      const release = holdPoll(group, () =>
        useGroupsStore.getState().closeGroup(group)
      );
      let active = true;
      setCompleted(undefined);
      const done = () => {
        if (active) setCompleted(attempt);
      };
      void useGroupsStore
        .getState()
        .openGroup(group, monitorAlerts)
        .then(done, done);
      return () => {
        active = false;
        release();
      };
    }, [group, ready, attempt, monitorAlerts])
  );
  return { finished: completed === attempt, retry };
}

export function useGroupAction(address: string) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = useCallback(
    () =>
      mounted.current &&
      AppLockSignal.isUnlocked() &&
      useGroupsStore.getState().account === address,
    [address]
  );
  /** Resolves true when the action failed and an alert said so. */
  return async (action: () => Promise<void>, after?: () => void) => {
    if (!current()) return false;
    try {
      await action();
      if (current()) after?.();
      return false;
    } catch {
      if (!current()) return false;
      Alert.alert('Messages', 'Check your connection and try again.');
      return true;
    }
  };
}
