/**
 * Callback Registry
 *
 * Stores callback functions that need to be passed between screens
 * without putting them in navigation params (which causes serialization warnings).
 *
 * Usage:
 * 1. Register callbacks before navigating:
 *    const callbackId = registerNavigationCallbacks({ onSuccess, onReject });
 *
 * 2. Pass only the callbackId in navigation params
 *
 * 3. In the target screen, retrieve and execute callbacks:
 *    const callbacks = getNavigationCallbacks(callbackId);
 *    callbacks?.onSuccess?.(result);
 *
 * 4. Clean up when done:
 *    clearNavigationCallbacks(callbackId);
 */

import type { ExitReason } from '@/services/walletconnect/requestCoordinator';

export interface CallbackNavigation {
  goBack(): boolean;
  canGoBack(): boolean;
  navigate: (...args: any[]) => void;
  replace: (name: string, params?: object) => boolean;
}

/** How a request ended, in words, for the caller to show as its result. */
export interface EndDescription {
  title: string;
  message?: string;
}

export interface NavigationCallbacks {
  /**
   * The target screen ended the request for reason; the caller settles it and
   * moves on, showing `shown` as the request's result when given.
   */
  onEnd?: (
    reason: ExitReason,
    navigation?: CallbackNavigation,
    shown?: EndDescription
  ) => Promise<void>;
  onSuccess?: (
    result: unknown,
    navigation?: CallbackNavigation
  ) => Promise<void>;
  onReject?: (navigation?: CallbackNavigation) => Promise<void>;
  /**
   * The request is for a network that isn't active: switch to it, then show
   * the review. Resolves once the review (or the switch's error) is presented.
   */
  onSwitchNetwork?: (navigation?: CallbackNavigation) => Promise<void>;
  /**
   * Called when the target screen is removed from the navigation stack,
   * however it was left (including the OS back button or a swipe-back). The
   * caller decides whether anything was left unanswered (TASK-257).
   */
  onDismiss?: () => void;
}

const callbackRegistry = new Map<string, NavigationCallbacks>();

/**
 * Generate a unique callback ID
 */
function generateCallbackId(): string {
  return `cb_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Register callbacks and return a unique ID to reference them
 */
export function registerNavigationCallbacks(
  callbacks: NavigationCallbacks
): string {
  const id = generateCallbackId();
  callbackRegistry.set(id, callbacks);
  return id;
}

/**
 * Retrieve callbacks by ID
 */
export function getNavigationCallbacks(
  id: string | undefined
): NavigationCallbacks | undefined {
  if (!id) return undefined;
  return callbackRegistry.get(id);
}

/**
 * Clear callbacks after use to prevent memory leaks
 */
export function clearNavigationCallbacks(id: string | undefined): void {
  if (id) {
    callbackRegistry.delete(id);
  }
}

/**
 * Clear all callbacks (useful for cleanup on app reset)
 */
export function clearAllNavigationCallbacks(): void {
  callbackRegistry.clear();
}
