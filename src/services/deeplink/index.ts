import { Alert, Platform, Linking } from 'react-native';
import Toast from 'react-native-toast-message';
import {
  CommonActions,
  NavigationContainerRef,
  StackActions,
} from '@react-navigation/native';
import { WalletConnectService } from '@/services/walletconnect';
import {
  parseWalletConnectUri,
  isWalletConnectUri,
  isWalletConnectPairingUri,
  isWalletConnectRequestUri,
  isVoiUri,
  wakeLinkSessionTopic,
  detectWalletConnectVersion,
  parseWalletConnectV1Uri,
} from '@/services/walletconnect/utils';
import { WalletConnectV1Client } from '@/services/walletconnect/v1';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import { feedQueue } from '@/services/walletconnect/feedQueue';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { noteOsLink } from '@/services/walletconnect/returnToDapp';
import {
  proposalArrival,
  requestArrival,
} from '@/services/walletconnect/arrivalItems';
import {
  requestRefFor,
  v1ProposalRefFor,
} from '@/services/walletconnect/requestRefs';
import { redactSensitiveForLog, redactError } from '@/utils/logRedaction';
import { safeDappText } from '@/utils/dappText';
import {
  isArc0090Uri,
  parseArc0090Uri,
  getArc0090UriType,
  resolveNetworkFromAuthority,
  isLegacyVoiUri,
  Arc0090PaymentUri,
  Arc0090KeyregUri,
  Arc0090ApplUri,
  Arc0090AppQueryUri,
  Arc0090AssetQueryUri,
  validatePaymentUri,
  validateKeyregUri,
  validateApplUri,
} from '@/utils/arc0090Uri';
import { canonicalAddress } from '@/utils/canonicalAddress';
import {
  notificationService,
  NotificationData,
} from '@/services/notifications';
import { address as isAddress } from '@/services/messaging/groups/groupFile';
import { readJoinedGroups } from '@/services/messaging/groups/storage';
import { useWalletStore } from '@/store/walletStore';
import { useNetworkStore } from '@/store/networkStore';
import {
  getAppModeEarly,
  useRemoteSignerStore,
} from '@/store/remoteSignerStore';
import type { AppMode } from '@/types/remoteSigner';
import { NetworkId } from '@/types/network';
import { findNetworkConfig } from '@/services/network/config';
import {
  MESSAGING_SCREENS,
  visibleTabs,
  type TabName,
} from '@/navigation/tabVisibility';
import { tabLinkParams, type LinkTab } from '@/navigation/tabLink';
import type { NavState } from '@/navigation/networkSwitchNavigation';
import { createPendingRouteQueue, PendingRouteQueue } from './pendingRoute';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';

// Log-redaction helpers (TASK-33): deep-link URIs and their parsed contents can
// embed full addresses, amounts, notes and other PII. These keep debug logs
// useful (request type, network, truncated address) without emitting the
// sensitive payload. Used for the console.* sites in handleArc0090Uri.
const redactAddress = (address?: string): string =>
  address && address.length > 6
    ? `${address.slice(0, 6)}…[redacted]`
    : '[redacted]';

// Summarize a notification for logs: keep non-sensitive routing fields but
// truncate the sender/receiver addresses and redact the amount.
const redactNotificationData = (
  data: NotificationData
): Record<string, unknown> =>
  data.type === 'group'
    ? { type: 'group' }
    : {
        type: data.type,
        eventType: data.eventType,
        sender: data.sender ? redactAddress(data.sender) : undefined,
        receiver: data.receiver ? redactAddress(data.receiver) : undefined,
        amount: data.amount !== undefined ? '[redacted]' : undefined,
        hasTxId: !!data.txId,
        contractId: data.contractId,
        tokenId: data.tokenId,
        round: data.round,
      };

export type DeepLinkHandler = (url: string) => Promise<boolean>;

export const V1_PAIRING_WAIT_MS = 60_000;

export const V1_BUSY_TOAST = {
  text1: 'Connection in progress',
  text2: 'Finish or cancel the open connection, then try again.',
};

export interface DeepLinkRoute {
  screen: string;
  params?: any;
  /**
   * Set by tabRoute: a screen in a tab's stack. navigateToRoute resolves it
   * against the navigation state when it navigates (see tabLinkParams).
   */
  intoTab?: { tab: LinkTab; screen: string; params?: object };
}

/**
 * A route to `screen` in `tab`'s stack, opened with the tab's root beneath
 * it. `params` names the screen the plain nested way, which the hidden-tab
 * check reads; the params it is navigated with are chosen when it navigates.
 */
function tabRoute(
  tab: LinkTab,
  screen: string,
  params?: object
): DeepLinkRoute {
  return {
    screen: 'Main',
    params: { screen: tab, params: { screen, params } },
    intoTab: { tab, screen, params },
  };
}

const INVALID_LINK_TITLE = 'Invalid Link';
/** `voi://wc`, alone or with a query: a wake link or a wrapped pairing uri. */
const VOI_WC_LINK = /^voi:\/\/wc(\?|$)/;
const INVALID_LINK_MESSAGE =
  'This link could not be read. It may be incomplete or damaged.';

// Routes that are a request the person is reviewing. A link or a
// notification tap never lands on or over one. One blocks when it is in the
// root stack (KeyregConfirm, AppCallConfirm, AppInfoModal), when it is on the
// focused path inside any root route (a tab's stack, under a root modal too),
// or when it is anywhere in the tab the link or tap goes into, focused or not
// (TransactionConfirmation in Home, for a payment link). A review in another
// tab that isn't focused does not block: nothing lands there.
// UniversalTransactionSigning and RemoteSignerTransactionReview are root and
// tab routes both; TransactionConfirmation and RekeyAccount are tab routes.
const REVIEW_ROUTES: readonly string[] = [
  'UniversalTransactionSigning',
  'TransactionConfirmation',
  'KeyregConfirm',
  'AppCallConfirm',
  'AppInfoModal',
  'RekeyAccount',
  'RemoteSignerTransactionReview',
];

/** Navigator state as far as the review check reads it (may be partial). */
type RouteTreeState = {
  index?: number;
  routes: readonly { name: string; state?: RouteTreeState }[];
};

const isReviewRoute = (route: { name: string }) =>
  REVIEW_ROUTES.includes(route.name);

/**
 * A review route on the focused path from `state` down: every route of each
 * navigator on the path counts, and the path goes on through the focused
 * route (the last one when the index is missing).
 */
function focusedPathHasReview(state: RouteTreeState | undefined): boolean {
  for (let current = state; current;) {
    if (current.routes.some(isReviewRoute)) return true;
    const focused = current.routes[current.index ?? current.routes.length - 1];
    current = focused?.state;
  }
  return false;
}

/** A review route anywhere under `state`, focused or not. */
function treeHasReview(state: RouteTreeState | undefined): boolean {
  const pending = state ? [state] : [];
  for (let current = pending.pop(); current; current = pending.pop()) {
    for (const route of current.routes) {
      if (isReviewRoute(route)) return true;
      if (route.state) pending.push(route.state);
    }
  }
  return false;
}

/**
 * The tab of Main a notification tap goes into: Home for payment-like taps,
 * Friends for a message tap, none for one that goes to Main itself.
 */
function notificationTargetTab(data: NotificationData): string | undefined {
  switch (data.type) {
    case 'payment':
    case 'arc200':
    case 'arc72':
    case 'key_registration':
    case 'test':
      return 'Home';
    case 'message':
    case 'group':
      return 'Friends';
    default:
      return undefined;
  }
}

// The tabs a network can hide, with how to say it isn't there.
const HIDEABLE_TABS: Partial<Record<TabName, string>> = {
  Friends: "Friends aren't",
  NFTs: "NFTs aren't",
};

/**
 * The app mode: the remote-signer store's once it has loaded, else the stored
 * one (a cold-start link can arrive before the store loads).
 */
async function currentAppMode(): Promise<AppMode> {
  const { isInitialized, appMode } = useRemoteSignerStore.getState();
  return isInitialized ? appMode : getAppModeEarly();
}

// Cross-platform alert helper
const showAlert = (
  title: string,
  message: string,
  buttons?: { text: string; onPress?: () => void; style?: string }[]
): Promise<boolean> => {
  return new Promise((resolve) => {
    if (Platform.OS === 'web') {
      if (buttons && buttons.length > 1) {
        const confirmed = window.confirm(`${title}\n\n${message}`);
        if (confirmed) {
          const confirmButton =
            buttons.find((b) => b.style !== 'cancel') || buttons[0];
          confirmButton?.onPress?.();
          resolve(true);
        } else {
          const cancelButton = buttons.find((b) => b.style === 'cancel');
          cancelButton?.onPress?.();
          resolve(false);
        }
      } else {
        window.alert(`${title}\n\n${message}`);
        buttons?.[0]?.onPress?.();
        resolve(true);
      }
    } else {
      Alert.alert(
        title,
        message,
        buttons?.map((b) => ({
          text: b.text,
          onPress: () => {
            b.onPress?.();
            resolve(b.style !== 'cancel');
          },
          style: b.style as any,
        })) || [{ text: 'OK', onPress: () => resolve(true) }]
      );
    }
  });
};

export class DeepLinkService {
  private static instance: DeepLinkService;
  private navigationRef: NavigationContainerRef<any> | null = null;
  private handlers: Map<string, DeepLinkHandler> = new Map();
  private pendingNotification: NotificationData | null = null;
  private isAppUnlocked: boolean = false;
  private linkingSubscription: { remove: () => void } | null = null;
  // DR-10 / TASK-381: cold-start delivery. Deep links and notification taps
  // are handed to this queue, which holds them until the NavigationContainer
  // is ready and then runs the unchanged handlers in arrival order.
  private readyListeners: Set<() => void> = new Set();
  private navigationRefUnsubscribes: (() => void)[] = [];
  private untrackedNotificationCount = 0;
  private readonly routeQueue: PendingRouteQueue = this.createRouteQueue();
  // TASK-257: the single v1 `call_request` listener and the client and
  // pairing topic it currently serves (see attachV1CallRequests).
  private v1CallRequestClient: WalletConnectV1Client | null = null;
  private v1CallRequestTopic = '';
  private v1PairingInFlight = false;
  private v1PairingTimer: ReturnType<typeof setTimeout> | null = null;

  static getInstance(): DeepLinkService {
    if (!DeepLinkService.instance) {
      const instance = new DeepLinkService();
      DeepLinkService.instance = instance;
      // TASK-469: a tap held for unlock carries the previous wallet's
      // addresses; a wipe drops it.
      registerWipeReset('deeplink-notification', () => {
        instance.pendingNotification = null;
      });
    }
    return DeepLinkService.instance;
  }

  constructor() {
    this.setupDefaultHandlers();
  }

  setNavigationRef(ref: NavigationContainerRef<any>): void {
    this.detachNavigationRefListeners();
    this.navigationRef = ref;
    // The container emits 'ready' at the same moment it calls its onReady
    // prop (@react-navigation/core BaseNavigationContainer: `onReadyRef.current?.()`
    // then `emitter.emit({ type: 'ready' })`). 'state' covers a root navigator
    // that unmounts and later remounts, after which 'ready' does not re-fire.
    if (typeof ref?.addListener === 'function') {
      this.navigationRefUnsubscribes = [
        ref.addListener('ready', this.notifyReadiness),
        ref.addListener('state', this.notifyReadiness),
      ];
    }
    // The container may already be ready (the 'ready' event fired before we
    // subscribed); let any queued route re-check now.
    this.notifyReadiness();
  }

  private createRouteQueue(): PendingRouteQueue {
    return createPendingRouteQueue({
      isReady: () => !!this.navigationRef?.isReady(),
      onReady: (cb) => {
        this.readyListeners.add(cb);
        return () => {
          this.readyListeners.delete(cb);
        };
      },
    });
  }

  private notifyReadiness = (): void => {
    for (const cb of Array.from(this.readyListeners)) {
      cb();
    }
  };

  private detachNavigationRefListeners(): void {
    const unsubscribes = this.navigationRefUnsubscribes;
    this.navigationRefUnsubscribes = [];
    for (const unsubscribe of unsubscribes) {
      try {
        unsubscribe();
      } catch {}
    }
  }

  /**
   * Hand a URL to the cold-start queue. Its handler (`handleUrl`, unchanged)
   * runs once navigation is ready; a repeat of the same URL while it is
   * queued/running or just finished (getInitialURL + the first 'url' event)
   * runs once.
   */
  private deliverUrl(url: string): Promise<void> {
    // Only links the OS delivers are noted for the return to the dApp; a
    // scanned link (testDeepLink) is not.
    noteOsLink(url);
    return this.routeQueue.deliver(`url:${url}`, async () => {
      await this.handleUrl(url);
    });
  }

  /**
   * Make this service the ONE owner of the v1 client's `call_request`
   * listener (TASK-257). Both a fresh v1 pairing and a restored v1 session
   * call this; the listener is removed before it is added, so re-pairing
   * never stacks a second listener and each request is delivered once.
   * `fallbackTopic` is the pairing topic used when the session data has no
   * handshake topic.
   */
  attachV1CallRequests(
    v1Client: WalletConnectV1Client,
    fallbackTopic: string
  ): void {
    if (this.v1CallRequestClient && this.v1CallRequestClient !== v1Client) {
      this.v1CallRequestClient.off('call_request', this.onV1CallRequest);
    }
    this.v1CallRequestClient = v1Client;
    this.v1CallRequestTopic = fallbackTopic;
    v1Client.off('call_request', this.onV1CallRequest);
    v1Client.on('call_request', this.onV1CallRequest);
  }

  private onV1CallRequest = (callRequest: any): void => {
    // Transform v1 call_request format to match v2 format
    // v1 format: { id, method, params: transactions[] }
    // v2 format: { id, topic, params: { request: { method, params: [transactions[]] }, chainId } }
    const sessionData = this.v1CallRequestClient?.getSessionData();
    const transformedRequest = {
      id: callRequest.id,
      topic: sessionData?.handshakeTopic || this.v1CallRequestTopic,
      params: {
        request: {
          method: callRequest.method,
          // Wrap transactions array in another array to match v2 format
          params: [callRequest.params],
        },
        // The session's own. Without one the request is refused, not guessed.
        chainId: sessionData?.chainId,
      },
    };

    // An admitted request enters the review queue and the host draws it; no
    // route is pushed. Duplicates are the coordinator's: admit suppresses an
    // open ref and retries an unanswered closed one.
    const coordinator = RequestCoordinator.getInstance();
    const ref = requestRefFor(transformedRequest, 1);
    void (async () => {
      const admission = await coordinator.admit(ref);
      if (admission.action !== 'show') return;
      await feedQueue(
        requestArrival({
          ref,
          requestEvent: transformedRequest,
          firstSeenMs: admission.firstSeenMs,
          sessions: () =>
            WalletConnectService.getInstance().getActiveSessions(),
        })
      );
    })().catch((error) => {
      console.error(
        '[DeepLinkService] Failed to queue V1 request:',
        redactError(error)
      );
    });
  };

  /**
   * Tear down the Linking subscription and the navigation-ready listeners
   * (unmount). A route still waiting for navigation is NOT dropped: a
   * cold-start notification has already been marked handled, so dropping it
   * would lose it for good. It stays queued and is delivered once a remount
   * calls setNavigationRef() with a ready container.
   */
  cleanup(): void {
    if (this.linkingSubscription) {
      this.linkingSubscription.remove();
      this.linkingSubscription = null;
    }
    this.detachNavigationRefListeners();
    this.navigationRef = null;
  }

  /**
   * Set the app's unlock state. Call this from AuthContext when unlock state changes.
   * When the app becomes unlocked, any pending notification navigation will be executed.
   */
  setUnlockState(isUnlocked: boolean): void {
    const wasUnlocked = this.isAppUnlocked;
    this.isAppUnlocked = isUnlocked;
    console.log(
      `[DeepLink] setUnlockState: ${wasUnlocked} -> ${isUnlocked}, pendingNotification: ${!!this.pendingNotification}`
    );

    // If app just unlocked and we have a pending notification, process it now
    if (isUnlocked && !wasUnlocked && this.pendingNotification) {
      console.log(
        '[DeepLink] App unlocked, processing pending notification:',
        redactNotificationData(this.pendingNotification)
      );
      const pendingData = this.pendingNotification;
      this.pendingNotification = null;
      // A wipe clears the held tap, so one still here predates no wipe.
      this.handleNotificationNavigation(pendingData);
    }
  }

  /**
   * Check if there's a pending notification waiting to be processed
   */
  hasPendingNotification(): boolean {
    return this.pendingNotification !== null;
  }

  async initialize(): Promise<void> {
    try {
      // Listen for incoming deep links FIRST, so a 'url' event that fires
      // while getInitialURL() is pending is not lost. If it is the same URL
      // as the initial one, the route queue runs it once (dedupe by key).
      // Idempotent: drop a previous subscription before re-subscribing.
      this.linkingSubscription?.remove();
      this.linkingSubscription = Linking.addEventListener('url', ({ url }) => {
        console.log('Received deep link:', redactSensitiveForLog(url));
        this.deliverUrl(url).catch((error) => {
          console.error('Failed to handle deep link:', redactError(error));
        });
      });

      // Handle initial URL if app was opened via deep link. Queued until the
      // navigation container is ready (DR-10), not awaited here: init must
      // not block on navigation readiness or on a prompt the handler shows.
      const initialUrl = await Linking.getInitialURL();
      if (initialUrl) {
        console.log(
          'Handling initial deep link:',
          redactSensitiveForLog(initialUrl)
        );
        this.deliverUrl(initialUrl).catch((error) => {
          console.error('Failed to handle deep link:', redactError(error));
        });
      }

      // Set up notification tap handler for navigation
      this.setupNotificationHandler();
    } catch (error) {
      console.error(
        'Failed to initialize deep link service:',
        redactError(error)
      );
      throw error;
    }
  }

  /**
   * Set up handler for notification taps to navigate to relevant screens
   */
  private setupNotificationHandler(): void {
    notificationService.setNotificationTapHandler(
      (data: NotificationData, notificationId?: string) => {
        // TASK-469: taken on arrival. A tap that arrives while a wipe runs
        // (the capture counts as wiped for good), or that is still waiting for
        // navigation, for unlock or behind a WalletConnect review when a wipe
        // starts, belongs to the wiped wallet and is dropped.
        const epoch = wipeEpoch();
        // Keyed by the notification identifier, so the cold-start response
        // and a response-listener event for the same tap route once. The
        // unlock gate below runs inside the queued call, i.e. after
        // navigation is ready, unchanged.
        const key = notificationId
          ? `notification:${notificationId}`
          : `notification:untracked:${++this.untrackedNotificationCount}`;
        return this.routeQueue.deliver(key, () =>
          this.handleNotificationTap(data, epoch)
        );
      }
    );
  }

  /**
   * The notification-tap handler body: hold the route until unlock, else
   * navigate. Runs from the route queue once navigation is ready.
   */
  private async handleNotificationTap(
    data: NotificationData,
    epoch: number
  ): Promise<void> {
    if (wipedSince(epoch)) {
      console.log('[DeepLink] Notification tap dropped by a wipe');
      return;
    }
    console.log(
      '[DeepLink] Notification tap handler called, isAppUnlocked:',
      this.isAppUnlocked,
      'data:',
      redactNotificationData(data)
    );

    // If app is locked, store the notification for later processing after unlock
    if (!this.isAppUnlocked) {
      console.log(
        '[DeepLink] App is locked, storing notification for after unlock'
      );
      this.pendingNotification = data;
      return;
    }

    await this.handleNotificationNavigation(data, epoch);
  }

  /**
   * Handle navigation for a notification tap
   * This is called either immediately (if app is unlocked) or after unlock
   */
  private handleNotificationNavigation(
    data: NotificationData,
    epoch: number = wipeEpoch()
  ): Promise<void> {
    return this.whenReviewQueueIdle(() => {
      // A wipe while the tap waited for the review queue drops it.
      if (wipedSince(epoch)) return Promise.resolve();
      // A tap that would land on or over an open review is dropped, not held:
      // it would otherwise jump the person somewhere long after the tap.
      if (this.reviewBlocks(notificationTargetTab(data))) {
        Toast.show({
          type: 'info',
          text1: 'Request open',
          text2: 'Finish or close the open request first.',
        });
        return Promise.resolve();
      }
      return this.navigateForNotification(data, epoch);
    });
  }

  /**
   * Run `run` once the WalletConnect review queue holds nothing: no head and
   * no result card (a waiting request always has one of the two in front of
   * it). A tap must not route the app under a review the person is in the
   * middle of, so it goes after the last one is done. The wait does not block
   * the route queue, so other links still run.
   */
  private whenReviewQueueIdle(run: () => Promise<void>): Promise<void> {
    const queue = RequestQueue.getInstance();
    const busy = () => this.isReviewHostShowing();
    if (!busy()) return run();
    const unsubscribe = queue.subscribe(() => {
      if (busy()) return;
      unsubscribe();
      run().catch((error) => {
        console.error(
          '[DeepLink] Notification navigation failed:',
          redactError(error)
        );
      });
    });
    return Promise.resolve();
  }

  private async navigateForNotification(
    data: NotificationData,
    epoch: number
  ): Promise<void> {
    console.log(
      'Processing notification navigation:',
      redactNotificationData(data)
    );

    switch (data.type) {
      case 'message':
      case 'group': {
        const group = data.type === 'group';
        if (!group && !data.sender) break;
        const inbox = tabRoute('Friends', 'MessagesInbox');
        if (this.refuseHiddenTab(inbox)) break;

        const receiver = data.receiver;
        let memberId: string | undefined;
        let openThread = !group && !receiver;
        if (group || receiver) {
          try {
            let store = useWalletStore.getState();
            // A cold-start unlock can beat wallet hydration.
            if (!store.isInitialized) {
              await store.initialize();
              store = useWalletStore.getState();
            }
            const wallet = store.wallet;
            if (wallet && receiver && (!group || isAddress(receiver))) {
              let target = wallet.accounts.find(
                (account) => account.address === receiver
              );
              if (group && !target) {
                const joined = await readJoinedGroups(
                  wallet.accounts.map((account) => account.address)
                );
                const members = wallet.accounts.filter((account) =>
                  joined
                    ?.get(account.address)
                    ?.some((g) => g.address === receiver)
                );
                target =
                  members.find(
                    (account) => account.id === wallet.activeAccountId
                  ) ?? members[0];
                memberId = target?.id;
              }
              if (group && wipedSince(epoch)) break;
              if (target && target.id !== wallet.activeAccountId) {
                await store.setActiveAccount(target.id);
              }
              openThread = group ? !!memberId : !!target;
            }
          } catch (error) {
            // Hydration or the switch failed: still land on the inbox.
            console.warn(
              'Receiver account resolution failed:',
              redactError(error)
            );
          }
        }
        if (group && wipedSince(epoch)) break;
        this.navigateToRoute(inbox);
        if (!openThread) break;
        // Let the inbox initialize before pushing a thread on top.
        setTimeout(() => {
          if (receiver) {
            const wallet = useWalletStore.getState().wallet;
            const active = wallet?.accounts.find(
              (account) => account.id === wallet.activeAccountId
            );
            if (group && (wipedSince(epoch) || active?.id !== memberId)) return;
            if (!group && active?.address !== receiver) return;
          }
          this.navigateToRoute(
            group
              ? tabRoute('Friends', 'GroupChat', { groupAddress: receiver })
              : tabRoute('Friends', 'Chat', { friendAddress: data.sender })
          );
        }, 100);
        break;
      }

      case 'payment':
      case 'arc200':
      case 'arc72':
        // Navigate to transaction detail or home
        // Since we don't have full transaction info in notification,
        // navigate to home screen which shows recent activity
        this.navigateToRoute({
          screen: 'Main',
          params: {
            screen: 'Home',
            params: {
              screen: 'HomeMain',
            },
          },
        });
        break;

      case 'key_registration':
      case 'test':
        // Navigate to home screen
        this.navigateToRoute({
          screen: 'Main',
          params: {
            screen: 'Home',
            params: {
              screen: 'HomeMain',
            },
          },
        });
        break;

      default:
        // Navigate to main screen
        this.navigateToRoute({
          screen: 'Main',
        });
        break;
    }
  }

  registerHandler(scheme: string, handler: DeepLinkHandler): void {
    this.handlers.set(scheme, handler);
  }

  private setupDefaultHandlers(): void {
    // WalletConnect URI handler
    this.registerHandler('wc', async (url: string) => {
      return this.handleWalletConnectUri(url);
    });

    // Voi URI handler (ARC-0090)
    this.registerHandler('voi', async (url: string) => {
      if (VOI_WC_LINK.test(url)) return this.handleVoiWcUri(url);
      return this.handleArc0090Uri(url);
    });

    // Algorand URI handler (ARC-0090)
    this.registerHandler('algorand', async (url: string) => {
      return this.handleArc0090Uri(url);
    });

    // Pera Wallet URI handler (ARC-0090)
    this.registerHandler('perawallet', async (url: string) => {
      return this.handleArc0090Uri(url);
    });

    // HTTPS universal link handler
    this.registerHandler('https', async (url: string) => {
      return this.handleUniversalLink(url);
    });
  }

  private async handleUrl(url: string): Promise<boolean> {
    try {
      const scheme = this.extractScheme(url);
      if (!scheme) {
        console.warn('No scheme found in URL:', redactSensitiveForLog(url));
        return false;
      }

      const handler = this.handlers.get(scheme);
      if (handler) {
        return await handler(url);
      }

      console.warn(
        'No handler registered for scheme:',
        redactSensitiveForLog(scheme)
      );
      return false;
    } catch (error) {
      console.error('Error handling deep link:', redactError(error));
      return false;
    }
  }

  private async handleWalletConnectUri(url: string): Promise<boolean> {
    try {
      // A wake link only brings the wallet forward: its request arrives over
      // the relay. Nothing to pair, show or refuse.
      if (wakeLinkSessionTopic(url).wake) return true;

      if (!isWalletConnectUri(url)) {
        await showAlert(INVALID_LINK_TITLE, INVALID_LINK_MESSAGE);
        return false;
      }

      // Detect WalletConnect version
      const version = detectWalletConnectVersion(url);

      if (version === 1) {
        return await this.handleWalletConnectV1Uri(url);
      } else if (version === 2) {
        return await this.handleWalletConnectV2Uri(url);
      } else {
        throw new Error('Unable to detect WalletConnect version from URI');
      }
    } catch (error) {
      // The pairing URI is NOT passed through. A v2 URI carries `symKey` and a
      // v1 URI carries `key` — the session key itself — and route params live
      // in navigation state, which is serialized and inspectable (same class as
      // TASK-224, mnemonics through route params). Nothing read it:
      // WalletConnectErrorScreen uses `error` only.
      await this.showPairingError(
        error instanceof Error ? error.message : 'Failed to connect'
      );

      return false;
    }
  }

  /**
   * The review host covers the navigator while a request or proposal is up and
   * while its result card is, until the person taps OK.
   */
  private isReviewHostShowing(): boolean {
    const snapshot = RequestQueue.getInstance().getSnapshot();
    return Boolean(snapshot.head || snapshot.result);
  }

  /** The names of the routes in the root stack, bottom first. */
  private rootRouteNames(): string[] {
    const state = this.navigationRef?.getRootState();
    return state?.routes.map((entry) => entry.name) ?? [];
  }

  /**
   * A review blocks a link or tap that goes to `targetTab` (a tab of Main;
   * none for one that pushes over the root or goes to Main itself): the
   * review host is showing, a review route is in the root stack or on the
   * focused path inside any root route, or one is anywhere in the target
   * tab's stack (see REVIEW_ROUTES).
   */
  private reviewBlocks(targetTab?: string): boolean {
    if (this.isReviewHostShowing()) return true;
    const root = this.navigationRef?.getRootState() as
      RouteTreeState | undefined;
    if (!root) return false;
    if (root.routes.some(isReviewRoute)) return true;
    if (root.routes.some((route) => focusedPathHasReview(route.state))) {
      return true;
    }
    if (!targetTab) return false;
    return root.routes.some(
      (route) =>
        route.name === 'Main' &&
        treeHasReview(
          route.state?.routes.find((tab) => tab.name === targetTab)?.state
        )
    );
  }

  /**
   * Refuse a routing link the app can't take now, telling the person why.
   * True when refused. A link that needs a wallet (a signing link, receive,
   * or an asset query, which opens in Home) needs a set-up one, read as Main
   * in the root stack (not on a fresh install, an onboarding or import flow,
   * or PIN setup). A link into a tab (`targetTab`) opens a wallet screen in
   * that tab's stack, which signer mode does not have. No link lands on or
   * over an open review (see reviewBlocks): a link has no reply channel, so
   * nothing is lost by opening it again once the review is done.
   */
  private async refuseLink(
    needsWallet: boolean,
    targetTab?: string
  ): Promise<boolean> {
    if (needsWallet && !this.rootRouteNames().includes('Main')) {
      await showAlert(
        'No Wallet Yet',
        'Create or import an account first, then open the link again.'
      );
      return true;
    }
    if (targetTab && (await currentAppMode()) === 'signer') {
      await showAlert(
        'Not Available',
        "Signer mode can't open this link. Open it on a device in wallet mode."
      );
      return true;
    }
    if (this.reviewBlocks(targetTab)) {
      await showAlert(
        'Request Already Open',
        'Finish or close the open request, then open the link again.'
      );
      return true;
    }
    return false;
  }

  /**
   * Tell the person a pairing link failed. While the review host is showing a
   * request, proposal or result it covers the navigator, so a pushed error screen would
   * sit unseen underneath and surface only once the queue empties, as an error
   * about an earlier link. A toast shows over the host instead, as the v1 busy
   * path does.
   */
  private async showPairingError(message: string): Promise<void> {
    if (this.isReviewHostShowing()) {
      Toast.show({
        type: 'error',
        text1: 'Connection failed',
        text2: message,
      });
      return;
    }
    await this.navigateToRoute({
      screen: 'WalletConnectError',
      params: { error: message },
    });
  }

  /**
   * A v1 pairing blocks a second v1 link only while it can still produce a
   * proposal: it clears on the proposal, on an error, on a failed connect, and
   * after a bounded wait, so a dApp that never sends one cannot block v1 links
   * until the app restarts.
   */
  private setV1PairingInFlight(inFlight: boolean): void {
    if (this.v1PairingTimer) {
      clearTimeout(this.v1PairingTimer);
      this.v1PairingTimer = null;
    }
    this.v1PairingInFlight = inFlight;
    if (inFlight) {
      this.v1PairingTimer = setTimeout(() => {
        this.v1PairingInFlight = false;
        this.v1PairingTimer = null;
      }, V1_PAIRING_WAIT_MS);
      (this.v1PairingTimer as { unref?: () => void }).unref?.();
    }
  }

  private async handleWalletConnectV1Uri(url: string): Promise<boolean> {
    try {
      // Parse v1 URI
      const parsed = parseWalletConnectV1Uri(url);
      if (!parsed) {
        throw new Error('Invalid WalletConnect v1 URI format');
      }

      // Initialize WalletConnect v1 client
      const v1Client = WalletConnectV1Client.getInstance();

      // Busy from a v1 item's admission until its answer, and any disconnect it
      // ends in, has finished: the coordinator counts it until it is closed and
      // answered, and the client counts the answer it makes after a decision.
      if (
        this.v1PairingInFlight ||
        RequestCoordinator.getInstance().hasOpenV1Item() ||
        v1Client.isAnswering()
      ) {
        Toast.show({ type: 'info', ...V1_BUSY_TOAST });
        return false;
      }

      // Set up event handlers
      v1Client.once(
        'session_request',
        (sessionRequest: { id?: number | string }) => {
          this.setV1PairingInFlight(false);
          const coordinator = RequestCoordinator.getInstance();
          const ref = v1ProposalRefFor(sessionRequest);
          void (async () => {
            const admission = await coordinator.admit(ref);
            if (admission.action !== 'show') return;
            try {
              await feedQueue(
                proposalArrival({
                  ref,
                  payload: sessionRequest,
                  metadata: (sessionRequest as { peerMeta?: unknown })
                    ?.peerMeta,
                  firstSeenMs: admission.firstSeenMs,
                })
              );
            } catch (error) {
              console.error(
                'Failed to queue WalletConnect v1 proposal:',
                redactError(error)
              );
            }
          })();
        }
      );

      // Transaction signing requests: one permanent listener, owned here
      // and shared with session restore (TASK-257).
      this.attachV1CallRequests(v1Client, parsed.topic);

      v1Client.once('error', (error) => {
        this.setV1PairingInFlight(false);
        console.error(
          'DeepLinkService: v1 connection error',
          redactError(error)
        );
        // See showPairingError: the v1 pairing URI carries `key=<hex>`, the
        // symmetric session key, and must not reach navigation state.
        void this.showPairingError(
          error instanceof Error ? error.message : 'Connection failed'
        );
      });

      // Connect to bridge
      this.setV1PairingInFlight(true);
      await v1Client.connect({
        topic: parsed.topic,
        version: parsed.version,
        bridge: parsed.bridge,
        key: parsed.key,
      });

      return true;
    } catch (error) {
      this.setV1PairingInFlight(false);
      console.error(
        'Failed to handle WalletConnect v1 URI:',
        redactError(error)
      );
      throw error;
    }
  }

  private async handleWalletConnectV2Uri(url: string): Promise<boolean> {
    try {
      // Determine URI type (pairing vs. request)
      if (isWalletConnectRequestUri(url)) {
        // This is a request deep link used to wake the app; do not call pair().
        // Let the pending session_request event drive navigation.
        return true;
      }

      // Initialize WalletConnect service if needed (pairing flow)
      const wcService = WalletConnectService.getInstance();
      if (!wcService) {
        throw new Error('WalletConnect service not available');
      }

      // Parse the URI to validate format
      const parsed = parseWalletConnectUri(url);
      if (!parsed.topic) {
        throw new Error('Invalid WalletConnect URI format - no topic found');
      }

      // Only pair on actual pairing URIs (require relay-protocol in query)
      if (!isWalletConnectPairingUri(url)) {
        throw new Error('Not a valid pairing URI - missing relay protocol');
      }

      // Initiate pairing
      await wcService.pair(url);

      return true;
    } catch (error) {
      console.error(
        'Failed to handle WalletConnect v2 URI:',
        redactError(error)
      );
      throw error;
    }
  }

  /**
   * Handle ARC-0090 URIs (voi://, algorand://, perawallet://)
   * Supports payment, keyreg, appl, app-query, and asset-query types
   */
  private async handleArc0090Uri(url: string): Promise<boolean> {
    try {
      console.log(
        '[DeepLink] handleArc0090Uri - received URI:',
        redactSensitiveForLog(url)
      );

      // Check for legacy voi:// format first (voi://send?to=...)
      if (isLegacyVoiUri(url)) {
        console.log(
          '[DeepLink] handleArc0090Uri - detected legacy voi:// format'
        );
        return await this.handleLegacyVoiUri(url);
      }

      // Check if it's a valid ARC-0090 URI
      if (!isArc0090Uri(url)) {
        console.log('[DeepLink] handleArc0090Uri - not a valid ARC-0090 URI');
        await showAlert(INVALID_LINK_TITLE, INVALID_LINK_MESSAGE);
        return false;
      }

      const uriType = getArc0090UriType(url);
      console.log('[DeepLink] handleArc0090Uri - uriType:', uriType);
      if (!uriType) {
        console.warn(
          '[DeepLink] Unknown ARC-0090 URI type:',
          redactSensitiveForLog(url)
        );
        await showAlert(INVALID_LINK_TITLE, INVALID_LINK_MESSAGE);
        return false;
      }

      const parsed = parseArc0090Uri(url);
      // Redacted summary only: parsed contains full address + amount/note params.
      console.log('[DeepLink] handleArc0090Uri - parsed:', {
        type: parsed?.type,
        network: parsed?.network,
        scheme: parsed?.scheme,
        address:
          parsed && 'address' in parsed
            ? redactAddress(parsed.address)
            : undefined,
        params: '[redacted]',
      });
      if (!parsed) {
        console.error(
          '[DeepLink] Failed to parse ARC-0090 URI:',
          redactSensitiveForLog(url)
        );
        await showAlert(INVALID_LINK_TITLE, INVALID_LINK_MESSAGE);
        return false;
      }

      // Resolve target network from URI
      const targetNetwork = resolveNetworkFromAuthority(
        parsed.network,
        parsed.scheme
      );
      console.log(
        '[DeepLink] handleArc0090Uri - targetNetwork:',
        targetNetwork
      );

      if (parsed.network.type !== 'none' && !targetNetwork) {
        await showAlert(
          'Unsupported Network',
          "This link is for a network this wallet doesn't support."
        );
        return false;
      }

      // The screen the link opens gets the link's network. When that isn't
      // the active network, the screen itself offers switch-or-reject; the
      // link never switches on its own.
      const linkNetwork =
        targetNetwork ?? useNetworkStore.getState().currentNetwork;

      const signing =
        parsed.type === 'payment' ||
        parsed.type === 'keyreg' ||
        parsed.type === 'appl';
      // A payment opens Send in Home and an asset query opens AssetDetail in
      // Home; the others push over the root. A link into Home needs Main in
      // the root stack.
      const targetTab =
        parsed.type === 'payment' || parsed.type === 'asset-query'
          ? 'Home'
          : undefined;
      if (await this.refuseLink(signing || targetTab === 'Home', targetTab)) {
        return false;
      }

      // Route to appropriate handler based on URI type
      console.log(
        '[DeepLink] handleArc0090Uri - routing to handler for type:',
        parsed.type
      );
      switch (parsed.type) {
        case 'payment':
          return await this.handlePaymentUri(
            parsed as Arc0090PaymentUri,
            linkNetwork
          );
        case 'keyreg':
          return await this.handleKeyregUri(
            parsed as Arc0090KeyregUri,
            linkNetwork
          );
        case 'appl':
          return await this.handleApplUri(
            parsed as Arc0090ApplUri,
            linkNetwork
          );
        case 'app-query':
          return await this.handleAppQueryUri(
            parsed as Arc0090AppQueryUri,
            linkNetwork
          );
        case 'asset-query':
          return await this.handleAssetQueryUri(
            parsed as Arc0090AssetQueryUri,
            linkNetwork
          );
        default:
          console.warn(
            'Unhandled ARC-0090 URI type:',
            redactSensitiveForLog(uriType)
          );
          await showAlert(INVALID_LINK_TITLE, INVALID_LINK_MESSAGE);
          return false;
      }
    } catch (error) {
      console.error('[DeepLink] handleArc0090Uri - error:', redactError(error));
      await showAlert(
        'Invalid Deep Link',
        error instanceof Error ? error.message : 'Failed to process URI'
      );
      return false;
    }
  }

  /**
   * Handle payment URI
   */
  private async handlePaymentUri(
    parsed: Arc0090PaymentUri,
    networkId: NetworkId
  ): Promise<boolean> {
    try {
      // Validate payment URI
      const validation = validatePaymentUri(parsed);
      if (!validation.valid) {
        console.error(
          'Invalid payment URI:',
          redactSensitiveForLog(validation.errors.join('; '))
        );
        await showAlert(
          'Invalid Payment Request',
          validation.errors.join('\n')
        );
        return false;
      }

      const params: Record<string, any> = {
        networkId,
        paymentRequest: true,
        requestNetworkId: undefined,
      };

      if (parsed.address) {
        params.recipient = parsed.address;
      }

      if (parsed.params.amount) {
        // Pass the raw base-unit amount through untouched. SendScreen resolves
        // the asset's real decimals and converts to display exactly once. This
        // matches the URI format and the legacy voi:// path (both raw).
        params.amount = parsed.params.amount;
      }

      if (parsed.params.asset) {
        const assetId = parseInt(parsed.params.asset);
        // Only set asset parameter if it's not the native token (0)
        if (assetId !== 0) {
          params.asset = parsed.params.asset;
        }
      }

      if (parsed.params.note || parsed.params.xnote) {
        // Prefer xnote (non-modifiable) over note
        params.note = parsed.params.xnote || parsed.params.note;
        params.isXnote = !!parsed.params.xnote;
      }

      if (parsed.params.label) {
        params.label = parsed.params.label;
      }

      // NEW: Pass fee parameter if provided
      if (parsed.params.fee) {
        params.fee = parsed.params.fee;
      }

      await this.navigateToRoute(tabRoute('Home', 'Send', params));

      return true;
    } catch (error) {
      console.error('Failed to handle payment URI:', redactError(error));
      return false;
    }
  }

  /**
   * Handle key registration URI
   */
  private async handleKeyregUri(
    parsed: Arc0090KeyregUri,
    networkId: NetworkId
  ): Promise<boolean> {
    try {
      // Redacted summary only: parsed carries the address plus participation/
      // vote/selection keys, fee and note, none of which belong in logs.
      console.log('[DeepLink] handleKeyregUri - parsed:', {
        type: parsed.type,
        network: parsed.network,
        scheme: parsed.scheme,
        address: redactAddress(parsed.address),
        isOnline: parsed.isOnline,
        participationKeys: '[redacted]',
        fee: parsed.params.fee !== undefined ? '[redacted]' : undefined,
        note:
          parsed.params.xnote || parsed.params.note ? '[redacted]' : undefined,
      });

      // Validate keyreg URI
      const validation = validateKeyregUri(parsed);
      console.log('[DeepLink] handleKeyregUri - validation:', validation);
      if (!validation.valid) {
        console.error(
          'Invalid keyreg URI:',
          redactSensitiveForLog(validation.errors.join('; '))
        );
        await showAlert(
          'Invalid Key Registration Request',
          validation.errors.join('\n')
        );
        return false;
      }

      const navParams = {
        address: parsed.address,
        votekey: parsed.params.votekey,
        selkey: parsed.params.selkey,
        sprfkey: parsed.params.sprfkey,
        votefst: parsed.params.votefst
          ? parseInt(parsed.params.votefst)
          : undefined,
        votelst: parsed.params.votelst
          ? parseInt(parsed.params.votelst)
          : undefined,
        votekd: parsed.params.votekd
          ? parseInt(parsed.params.votekd)
          : undefined,
        fee: parsed.params.fee ? parseInt(parsed.params.fee) : undefined,
        note: parsed.params.xnote || parsed.params.note,
        isOnline: parsed.isOnline,
        networkId,
      };
      // Redacted: navParams carries the address, participation keys, fee and
      // note. Log only the non-sensitive routing/round fields.
      console.log(
        '[DeepLink] handleKeyregUri - navigating to KeyregConfirm with params:',
        {
          address: redactAddress(navParams.address),
          isOnline: navParams.isOnline,
          networkId: navParams.networkId,
          votefst: navParams.votefst,
          votelst: navParams.votelst,
          votekd: navParams.votekd,
          participationKeys: '[redacted]',
          fee: navParams.fee !== undefined ? '[redacted]' : undefined,
          note: navParams.note ? '[redacted]' : undefined,
        }
      );

      // Show KeyregConfirm: replaces an open scanner, else pushes over the root
      await this.navigateToRoute(
        {
          screen: 'KeyregConfirm',
          params: navParams,
        },
        { replaceScanner: true }
      );

      console.log('[DeepLink] handleKeyregUri - navigation complete');
      return true;
    } catch (error) {
      console.error('[DeepLink] handleKeyregUri - error:', redactError(error));
      return false;
    }
  }

  /**
   * Handle application call URI
   */
  private async handleApplUri(
    parsed: Arc0090ApplUri,
    networkId: NetworkId
  ): Promise<boolean> {
    try {
      // Validate appl URI
      const validation = validateApplUri(parsed);
      if (!validation.valid) {
        console.error(
          'Invalid appl URI:',
          redactSensitiveForLog(validation.errors.join('; '))
        );
        await showAlert(
          'Invalid Application Call Request',
          validation.errors.join('\n')
        );
        return false;
      }

      // Show AppCallConfirm: replaces an open scanner, else pushes over the root
      await this.navigateToRoute(
        {
          screen: 'AppCallConfirm',
          params: {
            senderAddress: parsed.address,
            appId: parseInt(parsed.params.app[0]),
            foreignApps: parsed.params.app.slice(1).map((id) => parseInt(id)),
            method: parsed.params.method,
            args: parsed.params.arg,
            boxes: parsed.params.box,
            foreignAssets: parsed.params.asset?.map((id) => parseInt(id)),
            foreignAccounts: parsed.params.account,
            fee: parsed.params.fee ? parseInt(parsed.params.fee) : undefined,
            note: parsed.params.xnote || parsed.params.note,
            networkId,
          },
        },
        { replaceScanner: true }
      );

      return true;
    } catch (error) {
      console.error('Failed to handle appl URI:', redactError(error));
      return false;
    }
  }

  /**
   * Handle application query URI
   */
  private async handleAppQueryUri(
    parsed: Arc0090AppQueryUri,
    networkId: NetworkId
  ): Promise<boolean> {
    try {
      // Show AppInfoModal: replaces an open scanner, else pushes over the root
      await this.navigateToRoute(
        {
          screen: 'AppInfoModal',
          params: {
            appId: parseInt(parsed.appId),
            networkId,
            queryParams: parsed.params,
          },
        },
        { replaceScanner: true }
      );

      return true;
    } catch (error) {
      console.error('Failed to handle app query URI:', redactError(error));
      return false;
    }
  }

  /**
   * Handle asset query URI
   */
  private async handleAssetQueryUri(
    parsed: Arc0090AssetQueryUri,
    networkId: NetworkId
  ): Promise<boolean> {
    try {
      const walletStore = useWalletStore.getState();
      const activeAccountId = walletStore.wallet?.activeAccountId;

      // AssetDetail is a route of the Home tab's stack, not of the root
      // stack: it opens through Main > Home with HomeMain beneath it. An open
      // scanner is popped on the way (navigateToRoute, for Main).
      return await this.navigateToRoute(
        tabRoute('Home', 'AssetDetail', {
          assetId: parseInt(parsed.assetId),
          assetName: `Asset ${parsed.assetId}`,
          accountId: activeAccountId,
          networkId,
        })
      );
    } catch (error) {
      console.error('Failed to handle asset query URI:', redactError(error));
      return false;
    }
  }

  private async handleLegacyVoiUri(url: string): Promise<boolean> {
    try {
      if (!isVoiUri(url)) {
        return false;
      }

      // Parse Voi-specific URI
      const parsed = this.parseVoiUri(url);

      switch (parsed.action) {
        case 'send':
          if (await this.refuseLink(true, 'Home')) return false;
          await this.navigateToRoute(
            tabRoute('Home', 'Send', {
              recipient: canonicalAddress(parsed.params.to) ?? parsed.params.to,
              amount: parsed.params.amount,
              note: parsed.params.note,
              // voi://send pays native VOI, whatever network is current;
              // Send offers the switch when Voi isn't active.
              networkId: resolveNetworkFromAuthority({ type: 'none' }, 'voi'),
              paymentRequest: true,
              requestNetworkId: undefined,
            })
          );
          return true;

        case 'receive': {
          if (await this.refuseLink(true, 'Home')) return false;
          // Receive is a WalletStack route under the Home tab; it gets only
          // the params it takes.
          const { assetName, assetId, accountId } = parsed.params;
          const receiveParams: {
            assetName?: string;
            assetId?: number;
            accountId?: string;
          } = {};
          // The link's author chooses assetName, and Receive shows it in its
          // title: keep it as safe text, and drop a name left empty.
          const name = safeDappText(assetName);
          if (name) receiveParams.assetName = name;
          if (assetId && /^\d+$/.test(assetId)) {
            const id = Number(assetId);
            if (Number.isSafeInteger(id)) receiveParams.assetId = id;
          }
          if (accountId) receiveParams.accountId = accountId;
          await this.navigateToRoute(
            tabRoute('Home', 'Receive', receiveParams)
          );
          return true;
        }

        case 'connect':
          // Handle custom wallet connection
          return await this.handleWalletConnectUri(parsed.params.wc_uri || '');

        default:
          console.warn(
            'Unknown Voi URI action:',
            redactSensitiveForLog(parsed.action)
          );
          await showAlert(INVALID_LINK_TITLE, INVALID_LINK_MESSAGE);
          return false;
      }
    } catch (error) {
      console.error('Failed to handle legacy Voi URI:', redactError(error));
      return false;
    }
  }

  /**
   * `voi://wc`: a wake link, or `voi://wc?uri=<wc pairing uri>`, which pairs
   * exactly as `voi://connect?wc_uri=` does.
   */
  private async handleVoiWcUri(url: string): Promise<boolean> {
    try {
      if (wakeLinkSessionTopic(url).wake) return true;
      return await this.handleWalletConnectUri(
        this.parseVoiUri(url).params.uri || ''
      );
    } catch (error) {
      console.error('Failed to handle voi://wc URI:', redactError(error));
      return false;
    }
  }

  private async handleUniversalLink(url: string): Promise<boolean> {
    try {
      // Parse the URL to check if it's a www.getvoi.app link
      const urlObj = new URL(url);

      if (urlObj.hostname !== 'www.getvoi.app') {
        console.warn(
          'Universal link not for www.getvoi.app:',
          redactSensitiveForLog(url)
        );
        return false;
      }

      // Handle /wc path for WalletConnect
      if (urlObj.pathname.startsWith('/wc')) {
        if (wakeLinkSessionTopic(url).wake) return true;

        // Extract the WalletConnect URI from query parameters
        // Support both 'uri' and direct WC parameters
        const wcUri = urlObj.searchParams.get('uri');

        if (wcUri) {
          // Decode and handle the WalletConnect URI
          const decodedUri = decodeURIComponent(wcUri);
          console.log(
            'Handling WalletConnect URI from universal link:',
            redactSensitiveForLog(decodedUri)
          );
          return await this.handleWalletConnectUri(decodedUri);
        } else {
          console.warn(
            'No WalletConnect URI found in universal link:',
            redactSensitiveForLog(url)
          );
          await showAlert(INVALID_LINK_TITLE, INVALID_LINK_MESSAGE);
          return false;
        }
      }

      console.warn(
        'Unknown universal link path:',
        redactSensitiveForLog(urlObj.pathname)
      );
      return false;
    } catch (error) {
      console.error('Failed to handle universal link:', redactError(error));
      return false;
    }
  }

  private parseVoiUri(url: string): {
    action: string;
    params: Record<string, string>;
  } {
    // Voi URI format: voi://action?param1=value1&param2=value2
    const withoutProtocol = url.replace(/^voi:\/\//i, '');
    const [action, paramsString] = withoutProtocol.split('?');

    const params: Record<string, string> = {};
    if (paramsString) {
      const searchParams = new URLSearchParams(paramsString);
      for (const [key, value] of searchParams.entries()) {
        params[key] = value;
      }
    }

    return { action: action || '', params };
  }

  private extractScheme(url: string): string | null {
    const match = url.match(/^([^:]+):/);
    return match ? match[1] : null;
  }

  /**
   * A route to a tab the active network hides is not delivered: the person is
   * told the feature isn't available on that network. True when refused.
   */
  private refuseHiddenTab(route: DeepLinkRoute): boolean {
    if (route.screen !== 'Main' && !route.intoTab) return false;
    const tab =
      route.intoTab?.tab ?? (route.params?.screen as TabName | undefined);
    if (!tab || !(tab in HIDEABLE_TABS)) return false;
    const cfg = findNetworkConfig(useNetworkStore.getState().currentNetwork);
    if (!cfg) return false;
    let refusal = HIDEABLE_TABS[tab];
    if (visibleTabs(cfg).includes(tab)) {
      if (
        cfg.capabilities.messaging ||
        !route.intoTab ||
        !MESSAGING_SCREENS.has(route.intoTab.screen)
      )
        return false;
      refusal = "Messaging isn't";
    }
    void showAlert('Not Available', `${refusal} available on ${cfg.name}.`);
    return true;
  }

  private async navigateToRoute(
    route: DeepLinkRoute,
    options?: { replaceScanner?: boolean; push?: true }
  ): Promise<boolean> {
    if (this.refuseHiddenTab(route)) return false;
    // Log route name + param keys only; param values can carry
    // recipient addresses, amounts, notes and keyreg key material.
    console.log(
      '[DeepLink] navigateToRoute - route:',
      route.screen,
      'paramKeys:',
      route.params ? Object.keys(route.params) : [],
      'replaceScanner:',
      options?.replaceScanner
    );
    console.log(
      '[DeepLink] navigateToRoute - navigationRef:',
      !!this.navigationRef,
      'isReady:',
      this.navigationRef?.isReady()
    );

    if (!this.navigationRef?.isReady()) {
      console.warn('[DeepLink] Navigation not ready, waiting...');
      // DR-10: wait for the navigation container's ready signal instead of a
      // fixed 100 ms. The wait logs on a timeout but does not give up.
      await this.routeQueue.whenReady();
      if (this.refuseHiddenTab(route)) return false;
      if (!this.navigationRef?.isReady()) {
        // Unreachable in practice: whenReady() resolves only while ready.
        console.error('[DeepLink] Navigation not ready; route not delivered');
        return false;
      }
    }

    try {
      const rootState = this.navigationRef.getRootState();
      // A screen in a tab's stack: pushed onto the stack when it exists,
      // otherwise the stack is created with the tab's root beneath it.
      if (route.intoTab) {
        const { tab, screen, params } = route.intoTab;
        route = {
          screen: 'Main',
          params: tabLinkParams(
            rootState as NavState | undefined,
            tab,
            screen,
            params
          ),
        };
      }
      const scanner = options?.replaceScanner
        ? rootState?.routes.find((entry) => entry.name === 'QRScanner')
        : undefined;
      console.log(
        '[DeepLink] navigateToRoute - calling',
        scanner
          ? 'dispatch replace'
          : options?.replaceScanner || options?.push
            ? 'dispatch push'
            : 'navigate'
      );
      // Use type assertion to handle React Navigation's complex generic types
      if (scanner) {
        // An open scanner is dismissed: the screen takes its place.
        this.navigationRef.dispatch({
          ...StackActions.replace(route.screen, route.params),
          source: scanner.key,
          target: rootState?.key,
        });
      } else if (options?.replaceScanner || options?.push) {
        // Pushed over the root, so what is there (Main, or Onboarding) stays
        // beneath the screen and leaving it goes back there.
        this.navigationRef.dispatch(
          StackActions.push(route.screen, route.params)
        );
      } else {
        if (
          rootState?.routes[rootState.index]?.name === 'QRScanner' &&
          route.screen === 'Main'
        ) {
          // The scanner is a root modal: without pop, a second Main is pushed
          // above it and the scanner stays in the stack. Only the scanner is
          // popped: another root screen over Main (an import or setup flow)
          // holds work in progress, so Main is pushed over it and back
          // returns to it.
          this.navigationRef.dispatch(
            CommonActions.navigate(route.screen, route.params, { pop: true })
          );
        } else {
          (this.navigationRef as any).navigate(route.screen, route.params);
        }
      }
      console.log(
        '[DeepLink] navigateToRoute - navigation called successfully'
      );
      return true;
    } catch (error) {
      console.error(
        '[DeepLink] navigateToRoute - Failed to navigate:',
        route.screen,
        route.params ? Object.keys(route.params) : [],
        redactError(error)
      );
      throw error;
    }
  }

  // Utility method to test deep link handling
  async testDeepLink(url: string): Promise<boolean> {
    return await this.handleUrl(url);
  }
}
