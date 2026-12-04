import { useSyncExternalStore } from 'react';
import {
  falconReadyState,
  subscribeFalconReadyState,
  type FalconReadyState,
} from '@/services/secure/falcon/falconReady';

/**
 * Where the shared Falcon self-test run stands ('idle', 'pending', 'ready' or
 * 'unavailable'), re-rendering when it starts and when it settles. Reading it
 * never starts the run.
 */
export function useFalconReadyState(): FalconReadyState {
  return useSyncExternalStore(subscribeFalconReadyState, falconReadyState);
}
