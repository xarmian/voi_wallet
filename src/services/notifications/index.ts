/**
 * Push Notification Service
 *
 * Handles push notification registration, permissions, and preferences
 * for the Voi Wallet app.
 */

import * as Notifications from 'expo-notifications';
// Named import: expo-notifications 58 compiles its enums to
// `export var X = /*#__PURE__*/ function…({})`, which eslint-plugin-import's
// import/namespace cannot see, so `Notifications.AndroidImportance` is a lint
// false positive. tsc verifies this import.
import { AndroidImportance } from 'expo-notifications';
import * as Device from 'expo-device';
import { Platform, AppState, AppStateStatus } from 'react-native';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  isWipeWindowOpen,
  registerWipeReset,
  wipeEpoch,
  wipedSince,
} from '@/services/wipe/gate';
import algosdk from 'algosdk';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  setDeviceId,
} from '../supabase';
import {
  NotificationPreferences,
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationData,
  SubscriptionState,
} from './types';
import {
  takeAccountSubscribeToken,
  isAccountSubscribeTokenCurrent,
} from './subscribePass';
import {
  clearUnsubscribePending,
  isUnsubscribePending,
  markUnsubscribePending,
} from './unsubscribeMarker';
import Toast from 'react-native-toast-message';
import { AccountMetadata } from '@/types/wallet';
import { probeMessagesDefault } from './messageDefault';
import { deviceId } from '../../platform';
import { redactAddress, redactError } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';

const LAST_HANDLED_NOTIFICATION_KEY = '@voi_wallet/last_handled_notification';

/**
 * Addresses per `.in()` filter. It is serialised into the request URL, so an
 * unbounded list could pass the PostgREST or proxy URL limit.
 */
const ADDRESS_CHUNK_SIZE = 50;

/** How long a row write waits for a pending clear before it gives up. */
export const CLEAR_WAIT_MS = 15000;

const LOGGABLE_NOTIFICATION_TYPES: readonly string[] = [
  'message',
  'group',
  'payment',
  'arc200',
  'arc72',
  'key_registration',
  'test',
];

/**
 * A notification's type for a log line, and nothing else from its payload: the
 * data carries addresses, a txid and an amount. Only a known type is echoed,
 * since the value arrives in the push payload.
 */
function notificationTypeForLog(data: unknown): string {
  const type =
    data && typeof data === 'object'
      ? (data as { type?: unknown }).type
      : undefined;
  if (type === undefined) return 'none';
  return typeof type === 'string' && LOGGABLE_NOTIFICATION_TYPES.includes(type)
    ? type
    : 'unrecognised';
}

// Flag to track if notification handler has been configured
let notificationHandlerConfigured = false;

/**
 * Configure the notification handler for foreground notifications.
 * This is called lazily during initialize() to avoid triggering native module
 * access at module import time, which can crash on iOS simulator.
 */
function configureNotificationHandler(): void {
  if (notificationHandlerConfigured) {
    return;
  }
  notificationHandlerConfigured = true;

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });
}

/**
 * Notification Service
 * Singleton service for managing push notifications
 */
class NotificationService {
  private static instance: NotificationService;
  private deviceId: string | null = null;
  private pushToken: string | null = null;
  private pushTokenWarningsLogged = new Set<string>();
  private notificationListener: Notifications.Subscription | null = null;
  private responseListener: Notifications.Subscription | null = null;
  private appStateSubscription: ReturnType<
    typeof AppState.addEventListener
  > | null = null;
  // The second argument is the notification request identifier. The deep
  // link service keys its cold-start route queue on it, so the cold-start
  // response and a response-listener event for the same tap route once.
  private onNotificationTap:
    | ((
        data: NotificationData,
        notificationId?: string
      ) => void | Promise<void>)
    | null = null;
  private pendingNotificationTap: NotificationData | null = null;
  private pendingNotificationTapId: string | undefined = undefined;
  /** The delete of this device's rows that is running, if any. */
  private deviceRowsClear: Promise<boolean> | null = null;
  /** Requests that can add a row, from sent to settled. */
  private rowInserts = new Set<Promise<unknown>>();

  private constructor() {
    // Private constructor for singleton
  }

  /**
   * Get the singleton instance
   */
  static getInstance(): NotificationService {
    if (!NotificationService.instance) {
      const instance = new NotificationService();
      NotificationService.instance = instance;
      instance.registerForWipe();
    }
    return NotificationService.instance;
  }

  /**
   * Register what a wipe does here. Run when the service is created, and again
   * by the wipe itself: a release build creates the service on first use, and
   * signer mode never uses it, while the delivered notifications and the
   * server's rows are there either way.
   *
   * TASK-469: a queued tap carries the previous wallet's addresses,
   * transaction id and amount; a wipe drops it. The native layer also holds
   * the launch tap for the life of the process, and the wipe removes the
   * last-handled id, so a later initialize() in this process would deliver it
   * again: clear it too. Notifications already delivered show the previous
   * wallet's addresses and amounts in the notification centre, and the badge
   * counts them: dismiss them and clear the badge. The synchronous clears run
   * first; a throw from the native clear fails only this reset (the wipe
   * reports it). The two async calls are returned, so the wipe waits for them
   * (bounded) and reports this reset if either rejects or does not finish. The
   * web build has none of these (its module throws UnavailabilityError). The
   * push server still holds this device's subscriptions: a marker, started
   * before the native clear can throw and waited for like the two calls, has
   * them deleted now or by a later launch. The server request itself is never
   * waited for, since a wipe works offline.
   */
  registerForWipe(): void {
    registerWipeReset('notifications', () => {
      this.clearPendingNotificationTap();
      if (Platform.OS === 'web') return;
      const marked = this.requestDeviceRowsClear();
      // Still reported through Promise.all; this only covers a throw below.
      marked.catch(() => {});
      Notifications.clearLastNotificationResponse();
      return Promise.all([
        marked,
        Notifications.dismissAllNotificationsAsync(),
        Notifications.setBadgeCountAsync(0),
      ]);
    });
  }

  /**
   * Initialize the notification service
   * Call this early in app startup
   */
  async initialize(): Promise<void> {
    // TASK-492: the last-handled id below is wiped data; a start that
    // straddles a wipe does not write it back.
    const epoch = wipeEpoch();
    // Configure notification handler lazily to avoid iOS simulator crashes
    // This must happen before any notification operations
    configureNotificationHandler();

    if (!isSupabaseConfigured()) {
      console.log(
        'Supabase not configured, skipping notification initialization'
      );
      return;
    }

    // Get unique device ID and configure Supabase client with it
    this.deviceId = await deviceId.getDeviceId();
    setDeviceId(this.deviceId);

    // Finish a clear an earlier wipe could not. Not awaited: startup does not
    // wait for the server.
    void this.ensureDeviceRowsCleared();

    // Set up notification listeners
    this.setupListeners();

    // Check if app was opened by tapping a notification (cold start)
    const lastResponse = await Notifications.getLastNotificationResponseAsync();
    if (lastResponse) {
      const notificationId = lastResponse.notification.request.identifier;
      const lastHandledId = await AsyncStorage.getItem(
        LAST_HANDLED_NOTIFICATION_KEY
      );

      // Only process if we haven't already handled this notification
      if (notificationId !== lastHandledId) {
        const data = lastResponse.notification.request.content
          .data as unknown as NotificationData;
        if (data && data.type) {
          console.log(
            '[Notifications] Cold start from notification:',
            notificationId
          );

          // Mark as handled BEFORE processing
          if (!wipedSince(epoch))
            await AsyncStorage.setItem(
              LAST_HANDLED_NOTIFICATION_KEY,
              notificationId
            );

          // TASK-469: a launch tap read across a wipe belongs to the wiped
          // wallet; it is neither delivered nor queued.
          const wiped = wipedSince(epoch) || isWipeWindowOpen();
          if (wiped) {
            console.log('[Notifications] Launch tap dropped by a wipe');
          } else if (this.onNotificationTap) {
            this.onNotificationTap(data, notificationId);
          } else {
            this.pendingNotificationTap = data;
            this.pendingNotificationTapId = notificationId;
          }
        }
      }
    }

    // Set up app state listener to update last_active_at (idempotent: drop any
    // prior subscription so a repeated initialize() can't leak it).
    this.appStateSubscription?.remove();
    this.appStateSubscription = AppState.addEventListener(
      'change',
      this.handleAppStateChange
    );
  }

  /**
   * Clean up listeners
   */
  cleanup(): void {
    if (this.notificationListener) {
      this.notificationListener.remove();
      this.notificationListener = null;
    }
    if (this.responseListener) {
      this.responseListener.remove();
      this.responseListener = null;
    }
    if (this.appStateSubscription) {
      this.appStateSubscription.remove();
      this.appStateSubscription = null;
    }
  }

  /**
   * Set callback for notification taps
   */
  setNotificationTapHandler(
    handler: (
      data: NotificationData,
      notificationId?: string
    ) => void | Promise<void>
  ): void {
    this.onNotificationTap = handler;

    // If there was a pending notification tap before the handler was set, process it now
    if (this.pendingNotificationTap) {
      console.log(
        'Processing pending notification tap, type:',
        notificationTypeForLog(this.pendingNotificationTap)
      );
      const pendingData = this.pendingNotificationTap;
      const pendingId = this.pendingNotificationTapId;
      this.pendingNotificationTap = null;
      this.pendingNotificationTapId = undefined;
      handler(pendingData, pendingId);
    }
  }

  /**
   * Get any pending notification that was tapped before handler was ready
   */
  getPendingNotificationTap(): NotificationData | null {
    return this.pendingNotificationTap;
  }

  /**
   * Clear pending notification tap
   */
  clearPendingNotificationTap(): void {
    this.pendingNotificationTap = null;
    this.pendingNotificationTapId = undefined;
  }

  /**
   * Request notification permissions
   * @param options.prompt Whether to prompt if permission is not already granted
   * @returns true if permissions granted
   */
  async requestPermissions({ prompt = true } = {}): Promise<boolean> {
    if (!Device.isDevice) {
      console.warn('Push notifications only work on physical devices');
      return false;
    }

    const { status: existingStatus } =
      await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== 'granted' && prompt) {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }

    if (finalStatus !== 'granted') {
      this.warnRegistrationSkippedOnce('notification permission not granted');
      return false;
    }

    // Set up Android notification channels
    if (Platform.OS === 'android') {
      await this.setupAndroidChannels();
    }

    return true;
  }

  /**
   * Name why registration returned null before reaching the token step
   * (TASK-405), once per cause so a launch-time call doesn't repeat it.
   */
  private warnRegistrationSkippedOnce(cause: string): void {
    const key = `skipped|${cause}`;
    if (this.pushTokenWarningsLogged.has(key)) return;
    this.pushTokenWarningsLogged.add(key);
    console.warn('[Notifications] Push registration skipped:', cause);
  }

  /**
   * Register push token with the server
   * @param options.prompt Whether to prompt for permission (false during startup)
   * @returns The Expo push token or null if failed
   */
  async registerPushToken({ prompt = true } = {}): Promise<string | null> {
    const supabase = getSupabaseClient();
    if (!supabase) {
      this.warnRegistrationSkippedOnce('Supabase client unavailable');
      return null;
    }
    if (!this.deviceId) {
      this.warnRegistrationSkippedOnce('device ID unavailable');
      return null;
    }

    const hasPermission = await this.requestPermissions({ prompt });
    if (!hasPermission) return null;

    try {
      // Get Expo push token
      const projectId =
        Constants.expoConfig?.extra?.eas?.projectId ||
        Constants.easConfig?.projectId;

      if (!projectId) {
        console.error('EAS project ID not configured');
        return null;
      }

      let tokenData: Notifications.ExpoPushToken;
      try {
        tokenData = await Notifications.getExpoPushTokenAsync({ projectId });
      } catch (error) {
        const { code, message } = (error ?? {}) as {
          code?: unknown;
          message?: unknown;
        };
        if (
          code === 'E_REGISTRATION_FAILED' ||
          (typeof message === 'string' && message.includes('FIS_'))
        ) {
          // Native registration can fail with invalid Firebase credentials.
          // Warn once per distinct failure, without the native error's verbose
          // payload. The message is kept (truncated) because it carries the
          // reason, e.g. FIS_AUTH_ERROR vs SERVICE_NOT_AVAILABLE (TASK-405).
          const label = typeof code === 'string' ? code : 'FIS_ERROR';
          const reason =
            typeof message === 'string' ? message.slice(0, 160) : '';
          const key = `${label}|${reason}`;
          if (!this.pushTokenWarningsLogged.has(key)) {
            this.pushTokenWarningsLogged.add(key);
            console.warn(
              '[Notifications] Push token unavailable:',
              label,
              reason
            );
          }
          return null;
        }
        throw error;
      }
      this.pushToken = tokenData.data;

      // Register with server (using voiwallet schema)
      const { error } = await supabase
        .schema('voiwallet')
        .from('push_tokens')
        .upsert(
          {
            device_id: this.deviceId,
            push_token: this.pushToken,
            platform: Platform.OS as 'ios' | 'android',
            last_active_at: new Date().toISOString(),
            is_valid: true,
          },
          {
            onConflict: 'device_id,push_token',
          }
        );

      if (error) {
        console.error('Failed to register push token:', error);
        return null;
      }

      console.log('Push token registered successfully');
      return this.pushToken;
    } catch (error) {
      console.error('Error registering push token:', error);
      return null;
    }
  }

  /**
   * Subscribe an account to notifications
   * @param address - Algorand address to subscribe (58-char format)
   * @param preferences - Notification preferences
   */
  async subscribeAccount(
    address: string,
    preferences: Partial<NotificationPreferences> = {}
  ): Promise<boolean> {
    const epoch = wipeEpoch();
    // Validate address parameter to prevent data corruption
    const validatedAddress = this.validateAddress(address, 'subscribeAccount');
    if (!validatedAddress) {
      console.error(
        '[NotificationService] subscribeAccount called with invalid address, skipping subscription'
      );
      return false;
    }

    const supabase = getSupabaseClient();
    if (!supabase || !this.deviceId) {
      console.warn('Cannot subscribe: Supabase or device ID not available');
      return false;
    }

    if (!(await this.ensureDeviceRowsCleared()) || wipedSince(epoch)) {
      console.warn('Cannot subscribe: subscriptions are being cleared');
      return false;
    }

    const prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...preferences };

    const { error } = await this.trackRowInsert(
      supabase
        .schema('voiwallet')
        .from('account_subscriptions')
        .upsert(
          this.buildSubscriptionRow(this.deviceId, validatedAddress, prefs),
          {
            onConflict: 'device_id,account_address',
          }
        )
    );

    if (error) {
      console.error('Failed to subscribe account:', error);
      return false;
    }

    console.log(
      'Account subscribed to notifications:',
      redactAddress(validatedAddress)
    );
    return true;
  }

  /**
   * Subscribe all wallet accounts to notifications.
   *
   * Called on app startup (deferred, fire-and-forget) and when new accounts are
   * added. TASK-192 collapsed the former per-account loop — one `.single()`
   * read plus one upsert per account — into exactly ONE read and ONE write for
   * N accounts. The batching is subordinate to four correctness rules the old
   * loop got for free, and which a naive batch upsert would each destroy:
   *
   * 1. Accounts that ALREADY have preferences are excluded from the payload
   *    entirely. A blanket upsert of defaults would silently reset every user's
   *    notification settings on the next app start. A row with every flag off
   *    is the user's opt-out (see `disableAccount`) and must stay untouched.
   * 2. Defaults are per account, not per batch: an account whose own key is
   *    on this device gets `messages: true`; every other account gets `false`.
   * 3. FAIL CLOSED on the read. A single batch `.select()` succeeds or fails
   *    wholesale — it cannot say which account failed — so per-account error
   *    tolerance is incoherent here. If the read fails we abort the whole pass
   *    and write nothing, retrying on the next app start. (The old loop was
   *    fail-OPEN: `getPreferences` returns null for both "absent" and "query
   *    failed", which under a batch would make an errored account look brand
   *    new and overwrite its real settings.) Aborting resolves that ambiguity
   *    by removing the path where it matters: absent from a SUCCESSFUL batch
   *    read means genuinely absent.
   * 4. Insert-if-absent (`ignoreDuplicates`), not a blanket upsert, so a
   *    preference changed on another device between the read and the write is
   *    not clobbered.
   *
   * @param accounts - Wallet accounts to subscribe.
   * @param subscribeToken - Abort token taken at launch (see `subscribePass`).
   *   Re-checked immediately before the write; a teardown or account deletion
   *   in between drops the write. Defaults to a token taken on entry, which is
   *   correct for synchronous callers that are not working from a snapshot.
   */
  async subscribeAllAccounts(
    accounts: AccountMetadata[],
    subscribeToken: number = takeAccountSubscribeToken()
  ): Promise<void> {
    const epoch = wipeEpoch();
    if (accounts.length === 0) return;

    const supabase = getSupabaseClient();
    const deviceId = this.deviceId;
    if (!supabase || !deviceId) {
      console.warn(
        'Cannot subscribe accounts: Supabase or device ID not available'
      );
      return;
    }

    if (!(await this.ensureDeviceRowsCleared())) {
      console.warn(
        'Cannot subscribe accounts: subscriptions are being cleared'
      );
      return;
    }

    // Validate (checksum, not just length) BEFORE anything reaches the payload.
    // A batch write amplifies bad data, so a single malformed address must be
    // dropped here rather than corrupting a row. Deduplicate by address at the
    // same time: the table is keyed (device_id, account_address), so two wallet
    // entries sharing an address are one subscription. If any of them has
    // its own key here, the device can decrypt, so `messages` ORs across
    // duplicates.
    const pending = new Map<string, { messages: boolean }>();
    // Ask the custody check rather than trusting the type: it reads storage
    // only for a REKEYED record, which may or may not have kept its own key. An
    // unresolved probe skips that account this pass: defaults are
    // insert-if-absent, so writing `false` on a transient error would stick.
    const ownKeys = await Promise.all(accounts.map(probeMessagesDefault));
    for (const [index, account] of accounts.entries()) {
      const ownKey = ownKeys[index];
      if (ownKey === 'unresolved') continue;
      const address = this.validateAddress(
        account.address,
        'subscribeAllAccounts'
      );
      if (!address) continue;

      const messages = ownKey === 'present';
      const existing = pending.get(address);
      if (existing) {
        existing.messages = existing.messages || messages;
      } else {
        pending.set(address, { messages });
      }
    }

    if (pending.size === 0) return;

    const addresses = Array.from(pending.keys());

    // --- Chunked read: one query per CHUNK, not per account ---
    // `.in()` is serialised into the request URL, so an unbounded list grows
    // with wallet size and a large wallet can blow past PostgREST/proxy URL
    // limits. Combined with the fail-closed rule below that is not a degraded
    // read — it is a wallet that never subscribes anything, on every launch.
    // The old per-account loop had no aggregate limit; chunking keeps the
    // round-trip saving (N accounts -> ceil(N/50) reads, not N) without
    // reintroducing one.
    const existingRows: { account_address: string }[] = [];

    for (let i = 0; i < addresses.length; i += ADDRESS_CHUNK_SIZE) {
      const chunk = addresses.slice(i, i + ADDRESS_CHUNK_SIZE);
      const { data, error } = await supabase
        .schema('voiwallet')
        .from('account_subscriptions')
        .select('account_address')
        .eq('device_id', deviceId)
        .in('account_address', chunk);

      // Fail CLOSED, and abort the WHOLE pass on any chunk failing. Writing
      // defaults over accounts whose real preferences could not be read is the
      // one outcome the user cannot recover from, and a partially-read pass
      // cannot tell "absent" from "unread" for the chunks it never got.
      if (error || !data) {
        console.error(
          '[NotificationService] Aborting subscribe pass: failed to read existing subscriptions',
          error
        );
        return;
      }
      existingRows.push(...data);
    }

    const data = existingRows;

    const alreadySubscribed = new Set(
      (data as { account_address: string }[]).map((row) => row.account_address)
    );

    const rows = addresses
      .filter((address) => !alreadySubscribed.has(address))
      .map((address) =>
        this.buildSubscriptionRow(deviceId, address, {
          ...DEFAULT_NOTIFICATION_PREFERENCES,
          // Off by default for an account without its own key here.
          messages: pending.get(address)!.messages,
        })
      );

    if (rows.length === 0) {
      console.log(
        '[NotificationService] All accounts already subscribed, nothing to write'
      );
      return;
    }

    // Re-check the abort token as late as possible: the accounts array is a
    // snapshot taken before the read above, and an unmount or a deleteAccount
    // since then means this write would resurrect a subscription. So does a
    // wipe.
    if (!isAccountSubscribeTokenCurrent(subscribeToken) || wipedSince(epoch)) {
      console.log(
        '[NotificationService] Subscribe pass superseded (teardown, account deletion or wipe); skipping write'
      );
      return;
    }

    // --- ONE write for N accounts ---
    // ignoreDuplicates => ON CONFLICT DO NOTHING: insert-if-absent, so a row
    // created or edited on another device between the read and here survives.
    const { error: writeError } = await this.trackRowInsert(
      supabase.schema('voiwallet').from('account_subscriptions').upsert(rows, {
        onConflict: 'device_id,account_address',
        ignoreDuplicates: true,
      })
    );

    if (writeError) {
      console.error('Failed to subscribe accounts:', writeError);
      return;
    }

    console.log(
      `[NotificationService] Subscribed ${rows.length} account(s) to notifications`
    );
  }

  async subscribeGroups(addresses: string[], token: number): Promise<void> {
    const epoch = wipeEpoch();
    try {
      const deviceId = this.deviceId;
      const supabase = getSupabaseClient();
      if (!deviceId || !supabase || !addresses.length) return;

      const rows = [];
      for (const group of new Set(addresses)) {
        const address = this.validateAddress(group, 'subscribeGroups');
        if (!address) continue;
        rows.push(
          this.buildSubscriptionRow(deviceId, address, {
            ...DEFAULT_NOTIFICATION_PREFERENCES,
            messages: true,
            voiPayments: false,
            blockRewards: false,
            arc200Transfers: false,
            arc72Transfers: false,
            outgoingConfirmations: false,
            priceAlerts: false,
          })
        );
      }
      if (!rows.length || !(await this.ensureDeviceRowsCleared())) return;
      if (!isAccountSubscribeTokenCurrent(token) || wipedSince(epoch)) return;
      const { error } = await this.trackRowInsert(
        supabase
          .schema('voiwallet')
          .from('account_subscriptions')
          .upsert(rows, {
            onConflict: 'device_id,account_address',
            ignoreDuplicates: true,
          })
      );
      if (error) throw error;
    } catch {
      console.warn('Failed to subscribe groups');
    }
  }

  /**
   * Unsubscribe an account from notifications
   * @param address - Algorand address to unsubscribe (58-char format)
   */
  async unsubscribeAccount(address: string): Promise<boolean> {
    // Validate address parameter
    const validatedAddress = this.validateAddress(
      address,
      'unsubscribeAccount'
    );
    if (!validatedAddress) {
      console.error(
        '[NotificationService] unsubscribeAccount called with invalid address, skipping'
      );
      return false;
    }

    const supabase = getSupabaseClient();
    if (!supabase || !this.deviceId) return false;

    const { error } = await supabase
      .schema('voiwallet')
      .from('account_subscriptions')
      .delete()
      .eq('device_id', this.deviceId)
      .eq('account_address', validatedAddress);

    if (error) {
      console.error('Failed to unsubscribe account:', error);
      return false;
    }

    console.log(
      'Account unsubscribed from notifications:',
      redactAddress(validatedAddress)
    );
    return true;
  }

  /**
   * Delete this device's rows for accounts the wallet no longer holds. Never
   * rejects; whatever is left is retried at the next launch.
   *
   * The rows are read BEFORE the wallet: an account added while this runs is
   * either in the wallet read or has no row in the list, so its new row stays.
   * The exception is an address that had a stale row and is added back between
   * the wallet read and the delete: the next launch gives it the defaults.
   * @param readWalletAddresses - Wallet and wanted group addresses. Null, an empty
   *   list or a rejection means "unknown" and deletes nothing.
   * @param subscribeToken - See `subscribeAllAccounts`; also re-checked before
   *   each delete.
   */
  async removeStaleSubscriptions(
    readWalletAddresses: () => Promise<string[] | null>,
    subscribeToken: number
  ): Promise<void> {
    const epoch = wipeEpoch();
    try {
      const supabase = getSupabaseClient();
      const deviceId = this.deviceId;
      if (!supabase || !deviceId) return;
      if (!(await this.ensureDeviceRowsCleared())) return;

      const { data, error } = await supabase
        .schema('voiwallet')
        .from('account_subscriptions')
        .select('account_address')
        .eq('device_id', deviceId);
      if (error) throw error;
      if (!data?.length) return;

      const held = await readWalletAddresses();
      if (!held?.length) return;

      const inWallet = new Set(held);
      const stale = (data as { account_address: string }[])
        .map((row) => row.account_address)
        .filter((address) => !inWallet.has(address));

      for (let i = 0; i < stale.length; i += ADDRESS_CHUNK_SIZE) {
        if (
          !isAccountSubscribeTokenCurrent(subscribeToken) ||
          wipedSince(epoch)
        )
          return;
        const { error: deleteError } = await supabase
          .schema('voiwallet')
          .from('account_subscriptions')
          .delete()
          .eq('device_id', deviceId)
          .in('account_address', stale.slice(i, i + ADDRESS_CHUNK_SIZE));
        if (deleteError) throw deleteError;
      }
      if (stale.length > 0)
        console.log(
          `[NotificationService] Removed ${stale.length} stale subscription(s)`
        );
    } catch (error) {
      console.warn(
        '[NotificationService] Removing stale subscriptions failed:',
        redactError(error)
      );
    }
  }

  /**
   * Turn every notification off for an account while keeping its row
   * (TASK-603). Deleting the row is not an opt-out: the next launch's
   * `subscribeAllAccounts` inserts defaults for any account without one. A row
   * with every `notify_*` false is left alone by that pass, and the push sender
   * sends nothing for it. Thresholds are kept from `keep`, so a later Enable
   * restores them.
   * @param address - Algorand address (58-char format)
   * @param keep - Current preferences; only the thresholds are written
   */
  async disableAccount(
    address: string,
    keep: NotificationPreferences
  ): Promise<boolean> {
    const epoch = wipeEpoch();
    const validatedAddress = this.validateAddress(address, 'disableAccount');
    if (!validatedAddress) {
      console.error(
        '[NotificationService] disableAccount called with invalid address, skipping'
      );
      return false;
    }

    const supabase = getSupabaseClient();
    if (!supabase || !this.deviceId) {
      console.warn('Cannot disable: Supabase or device ID not available');
      return false;
    }

    if (!(await this.ensureDeviceRowsCleared()) || wipedSince(epoch)) {
      console.warn('Cannot disable: subscriptions are being cleared');
      return false;
    }

    const off: NotificationPreferences = {
      messages: false,
      voiPayments: false,
      blockRewards: false,
      arc200Transfers: false,
      arc72Transfers: false,
      outgoingConfirmations: false,
      priceAlerts: false,
      minVoiAmount: keep.minVoiAmount,
      minArc200Amount: keep.minArc200Amount,
      priceAlertThreshold: keep.priceAlertThreshold,
    };

    const { error } = await this.trackRowInsert(
      supabase
        .schema('voiwallet')
        .from('account_subscriptions')
        .upsert(
          this.buildSubscriptionRow(this.deviceId, validatedAddress, off),
          {
            onConflict: 'device_id,account_address',
          }
        )
    );

    if (error) {
      console.error('Failed to disable account notifications:', error);
      return false;
    }

    console.log(
      'Account notifications disabled:',
      redactAddress(validatedAddress)
    );
    return true;
  }

  /**
   * Update notification preferences for an account
   * @param address - Algorand address (58-char format)
   * @param preferences - Partial preferences to update
   */
  async updatePreferences(
    address: string,
    preferences: Partial<NotificationPreferences>
  ): Promise<boolean> {
    const epoch = wipeEpoch();
    // Validate address parameter
    const validatedAddress = this.validateAddress(address, 'updatePreferences');
    if (!validatedAddress) {
      console.error(
        '[NotificationService] updatePreferences called with invalid address, skipping'
      );
      return false;
    }

    const supabase = getSupabaseClient();
    if (!supabase || !this.deviceId) return false;

    if (!(await this.ensureDeviceRowsCleared()) || wipedSince(epoch)) {
      console.warn(
        'Cannot update preferences: subscriptions are being cleared'
      );
      return false;
    }

    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (preferences.messages !== undefined) {
      updates.notify_messages = preferences.messages;
    }
    if (preferences.voiPayments !== undefined) {
      updates.notify_voi_payments = preferences.voiPayments;
    }
    if (preferences.blockRewards !== undefined) {
      updates.notify_proposer_payouts = preferences.blockRewards;
    }
    if (preferences.arc200Transfers !== undefined) {
      updates.notify_arc200_transfers = preferences.arc200Transfers;
    }
    if (preferences.arc72Transfers !== undefined) {
      updates.notify_arc72_transfers = preferences.arc72Transfers;
    }
    if (preferences.outgoingConfirmations !== undefined) {
      updates.notify_outgoing_confirmations = preferences.outgoingConfirmations;
    }
    if (preferences.priceAlerts !== undefined) {
      updates.notify_price_alerts = preferences.priceAlerts;
    }
    if (preferences.minVoiAmount !== undefined) {
      updates.min_voi_amount = preferences.minVoiAmount;
    }
    if (preferences.minArc200Amount !== undefined) {
      updates.min_arc200_amount = preferences.minArc200Amount;
    }
    if (preferences.priceAlertThreshold !== undefined) {
      updates.price_alert_threshold_percent = preferences.priceAlertThreshold;
    }

    const { data, error } = await supabase
      .schema('voiwallet')
      .from('account_subscriptions')
      .update(updates)
      .eq('device_id', this.deviceId)
      .eq('account_address', validatedAddress)
      .select('account_address');

    if (error || !data?.length) {
      console.warn(
        'Failed to update preferences:',
        error ?? 'update matched no rows'
      );
      return false;
    }

    return true;
  }

  /**
   * Get notification preferences for an account
   * @param address - Algorand address (58-char format)
   */
  async getPreferences(
    address: string
  ): Promise<NotificationPreferences | null> {
    // Validate address parameter
    const validatedAddress = this.validateAddress(address, 'getPreferences');
    if (!validatedAddress) {
      return null;
    }

    const supabase = getSupabaseClient();
    if (!supabase || !this.deviceId) return null;

    const { data, error } = await supabase
      .schema('voiwallet')
      .from('account_subscriptions')
      .select('*')
      .eq('device_id', this.deviceId)
      .eq('account_address', validatedAddress)
      .single();

    if (error || !data) {
      return null;
    }

    return this.rowToPreferences(data);
  }

  /**
   * Read an account's stored subscription, telling an absent row apart from a
   * failed read (TASK-603). `getPreferences` returns null for both; a caller
   * that writes based on the answer must not treat an unread row as absent.
   * @param address - Algorand address (58-char format)
   */
  async getSubscription(address: string): Promise<SubscriptionState> {
    const validatedAddress = this.validateAddress(address, 'getSubscription');
    if (!validatedAddress) return { state: 'error' };

    const supabase = getSupabaseClient();
    if (!supabase || !this.deviceId) return { state: 'error' };

    const { data, error } = await supabase
      .schema('voiwallet')
      .from('account_subscriptions')
      .select('*')
      .eq('device_id', this.deviceId)
      .eq('account_address', validatedAddress)
      .maybeSingle();

    if (error) {
      console.warn(
        'Failed to read notification subscription:',
        redactError(error)
      );
      return { state: 'error' };
    }
    if (!data) return { state: 'absent' };

    return { state: 'present', preferences: this.rowToPreferences(data) };
  }

  /**
   * Clear notification badge count
   */
  async clearBadge(): Promise<void> {
    await Notifications.setBadgeCountAsync(0);
  }

  /**
   * Get the current device ID
   */
  getDeviceId(): string | null {
    return this.deviceId;
  }

  /**
   * Check if notifications are enabled
   */
  async areNotificationsEnabled(): Promise<boolean> {
    const { status } = await Notifications.getPermissionsAsync();
    return status === 'granted';
  }

  /**
   * Read the notification permission without prompting. `canAskAgain` false
   * means the system will not show the prompt again, so only the device
   * settings can turn notifications on (TASK-565).
   */
  async getPermissionState(): Promise<{
    status: Notifications.NotificationPermissionsStatus['status'];
    canAskAgain: boolean;
  }> {
    const { status, canAskAgain } = await Notifications.getPermissionsAsync();
    return { status, canAskAgain };
  }

  /**
   * Record that this device's rows must go, then start deleting them. Resolves
   * once the marker is stored, without waiting for the server; rejects when it
   * could not be stored. Without a device id the marker alone has the next
   * launch do it.
   */
  async requestDeviceRowsClear(): Promise<void> {
    await markUnsubscribePending();
    if (this.deviceId) void this.clearDeviceRows();
  }

  // Private methods

  /**
   * True when no clear of this device's rows is pending, finishing a pending
   * one first. A caller that writes rows must not write on false: the clear is
   * retried later and would delete them. The marker is read on every call,
   * since a wipe can set it at any time. False after CLEAR_WAIT_MS, while the
   * clear itself goes on. Never rejects.
   */
  private async ensureDeviceRowsCleared(): Promise<boolean> {
    if (this.deviceRowsClear) return this.waitForClear(this.deviceRowsClear);
    try {
      if (!(await isUnsubscribePending())) return true;
    } catch (error) {
      console.warn(
        '[NotificationService] Reading the unsubscribe marker failed:',
        redactError(error)
      );
      return false;
    }
    return this.waitForClear(this.clearDeviceRows());
  }

  private waitForClear(clear: Promise<boolean>): Promise<boolean> {
    return withTimeout(
      clear,
      CLEAR_WAIT_MS,
      () => new Error('Waiting for the subscription clear timed out')
    ).catch(() => false);
  }

  /**
   * Send a request that can add a row and remember it until it settles, so a
   * clear can wait for it. Call it right after the wipe check, with no await
   * in between.
   */
  private trackRowInsert<T>(request: PromiseLike<T>): Promise<T> {
    const sent = Promise.resolve(request);
    this.rowInserts.add(sent);
    const settled = () => this.rowInserts.delete(sent);
    sent.then(settled, settled);
    return sent;
  }

  /**
   * Delete this device's rows, then the marker. One at a time; never rejects.
   * The request has no deadline: one given up on could still reach the server
   * after a retry succeeded, and delete rows written since.
   */
  private clearDeviceRows(): Promise<boolean> {
    this.deviceRowsClear ??= this.runDeviceRowsClear().finally(() => {
      this.deviceRowsClear = null;
    });
    return this.deviceRowsClear;
  }

  private async runDeviceRowsClear(): Promise<boolean> {
    try {
      const supabase = getSupabaseClient();
      if (!supabase || !this.deviceId) return false;

      // A row request sent before the wipe could land after the delete and
      // stay, so let each one settle first. If the app stops meanwhile, the
      // marker has the next launch do this.
      await Promise.allSettled([...this.rowInserts]);

      const { error } = await supabase
        .schema('voiwallet')
        .from('account_subscriptions')
        .delete()
        .eq('device_id', this.deviceId);
      if (error) throw error;
      await clearUnsubscribePending();
      return true;
    } catch (error) {
      console.warn(
        "[NotificationService] Clearing this device's subscriptions failed:",
        redactError(error)
      );
      return false;
    }
  }

  /** Map a stored `account_subscriptions` row to preferences. */
  private rowToPreferences(
    data: Record<string, unknown>
  ): NotificationPreferences {
    return {
      messages: data.notify_messages as boolean,
      voiPayments: data.notify_voi_payments as boolean,
      blockRewards: (data.notify_proposer_payouts as boolean | null) ?? false,
      arc200Transfers: data.notify_arc200_transfers as boolean,
      arc72Transfers: data.notify_arc72_transfers as boolean,
      outgoingConfirmations: data.notify_outgoing_confirmations as boolean,
      priceAlerts: data.notify_price_alerts as boolean,
      minVoiAmount: data.min_voi_amount as number,
      minArc200Amount: data.min_arc200_amount as number,
      priceAlertThreshold: data.price_alert_threshold_percent as number,
    };
  }

  /**
   * Build one `account_subscriptions` row. Shared by the single-account
   * subscribe and the batch pass so both write an identical column set.
   */
  private buildSubscriptionRow(
    deviceId: string,
    address: string,
    prefs: NotificationPreferences
  ): Record<string, unknown> {
    return {
      device_id: deviceId,
      account_address: address,
      notify_messages: prefs.messages,
      notify_voi_payments: prefs.voiPayments,
      notify_proposer_payouts: prefs.blockRewards,
      notify_arc200_transfers: prefs.arc200Transfers,
      notify_arc72_transfers: prefs.arc72Transfers,
      notify_outgoing_confirmations: prefs.outgoingConfirmations,
      notify_price_alerts: prefs.priceAlerts,
      min_voi_amount: prefs.minVoiAmount,
      min_arc200_amount: prefs.minArc200Amount,
      price_alert_threshold_percent: prefs.priceAlertThreshold,
      updated_at: new Date().toISOString(),
    };
  }

  /**
   * Validate and normalize an address parameter.
   * Logs a warning and attempts recovery if an object is passed instead of a string.
   *
   * TASK-192: this used to accept ANY 58-character string — no checksum, no
   * decode — so a truncated or corrupted address passed the gate and was
   * written verbatim. It now runs the real checksum check (`isValidAddress`,
   * as `services/envoi` does), because the batch subscribe amplifies bad data
   * across a whole wallet in one write.
   *
   * @param address - The address parameter to validate
   * @param context - Method name for logging context
   * @returns Validated address string, or null if invalid
   */
  private validateAddress(address: unknown, context: string): string | null {
    // Already a valid address string
    if (typeof address === 'string' && algosdk.isValidAddress(address)) {
      return address;
    }

    // Object with address property (AccountMetadata or similar mistakenly passed)
    if (address && typeof address === 'object') {
      const obj = address as Record<string, unknown>;

      // Log warning with details for debugging
      console.warn(
        `[NotificationService] ${context}: Received object instead of address string.`,
        'Keys:',
        Object.keys(obj),
        'Has address:',
        'address' in obj,
        'Has publicKey:',
        'publicKey' in obj
      );

      // Try to extract address from the object
      if (
        'address' in obj &&
        typeof obj.address === 'string' &&
        algosdk.isValidAddress(obj.address)
      ) {
        console.warn(
          `[NotificationService] ${context}: Recovered address from object:`,
          redactAddress(obj.address)
        );
        return obj.address;
      }
    }

    console.error(
      `[NotificationService] ${context}: Invalid address parameter:`,
      typeof address === 'string' ? redactAddress(address) : typeof address
    );
    return null;
  }

  private setupListeners(): void {
    // Idempotent: drop any existing subscriptions before re-subscribing so a
    // repeated initialize() (without an intervening cleanup()) can't leak the
    // previous listeners.
    this.notificationListener?.remove();
    this.responseListener?.remove();

    // Handle notifications received while app is foregrounded
    this.notificationListener = Notifications.addNotificationReceivedListener(
      (notification) => {
        // Show in-app toast for foreground notifications
        const { title, body, data } = notification.request.content;
        console.log(
          'Notification received in foreground, type:',
          notificationTypeForLog(data)
        );
        if (title || body) {
          Toast.show({
            type: 'info',
            text1: title || 'Notification',
            text2: body || undefined,
            visibilityTime: 4000,
            position: 'top',
            onPress: () => {
              // Trigger the same navigation as tapping the system notification
              Toast.hide();
              if (this.onNotificationTap && data) {
                this.onNotificationTap(data as unknown as NotificationData);
              }
            },
          });
        }
      }
    );

    // Handle notification taps
    this.responseListener =
      Notifications.addNotificationResponseReceivedListener((response) => {
        // The native side also keeps this tap as the last response, and
        // initialize() reads that one: it runs again when Android recreates the
        // activity or notifications are turned on. Taken here, it is done.
        try {
          Notifications.clearLastNotificationResponse();
        } catch {
          console.warn('[Notifications] Could not clear the last response');
        }

        const data = response.notification.request.content
          .data as unknown as NotificationData;
        const notificationId = response.notification.request.identifier;

        // TASK-469: a tap that arrives while a wipe runs belongs to the wallet
        // being wiped; it is neither delivered nor queued, and its payload is
        // not logged.
        if (isWipeWindowOpen()) {
          console.log('[Notifications] Tap dropped by a wipe');
          return;
        }
        console.log('Notification tapped, type:', notificationTypeForLog(data));

        if (this.onNotificationTap) {
          this.onNotificationTap(data, notificationId);
        } else {
          // Handler not set yet (app still initializing), store for later
          console.log('No notification tap handler set yet, storing for later');
          this.pendingNotificationTap = data;
          this.pendingNotificationTapId = notificationId;
        }
      });
  }

  private handleAppStateChange = async (
    nextAppState: AppStateStatus
  ): Promise<void> => {
    if (nextAppState === 'active') {
      // Update last_active_at when app comes to foreground
      const supabase = getSupabaseClient();
      if (supabase && this.deviceId && this.pushToken) {
        await supabase
          .schema('voiwallet')
          .from('push_tokens')
          .update({ last_active_at: new Date().toISOString() })
          .eq('device_id', this.deviceId)
          .eq('push_token', this.pushToken);
      }

      // Clear badge when app is opened
      await this.clearBadge();
    }
  };

  private async setupAndroidChannels(): Promise<void> {
    // Messages channel
    await Notifications.setNotificationChannelAsync('messages', {
      name: 'Messages',
      description: 'Encrypted message notifications',
      importance: AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#8B5CF6',
    });

    // Transactions channel
    await Notifications.setNotificationChannelAsync('transactions', {
      name: 'Transactions',
      description: 'Payment and token transfer notifications',
      importance: AndroidImportance.DEFAULT,
      vibrationPattern: [0, 250],
      lightColor: '#10B981',
    });

    // Default channel
    await Notifications.setNotificationChannelAsync('default', {
      name: 'General',
      description: 'General notifications',
      importance: AndroidImportance.DEFAULT,
    });
  }
}

// Export singleton getter
export const notificationService = NotificationService.getInstance();

// Export types
export * from './types';
