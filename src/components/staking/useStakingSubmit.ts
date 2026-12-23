/**
 * Submitting a signed stake, withdraw or claim group, as the swap does:
 * refuse a group with a declined slot, withhold the send after a lock or
 * background since signing, check the network is still the one built on (no
 * await between that check and the submit), then announce, refresh the
 * stakes, the validator list and balances now and again after 5 s, and open
 * My stakes. A send that may have gone through (pending, or maybe submitted)
 * is treated the same way, so the flow can't build and send another group.
 */
import { useCallback } from 'react';
import { Alert } from 'react-native';
import { CommonActions, useNavigation } from '@react-navigation/native';
import { Buffer } from 'buffer';
import { NetworkService } from '@/services/network';
import {
  NetworkChangedError,
  assertActiveNetwork,
} from '@/services/network/activeNetwork';
import {
  FLOW_LAPSE_TITLE,
  FLOW_WITHHELD_BEFORE_SEND_MESSAGE,
  flowLapsedSince,
} from '@/services/auth/flowLapse';
import { useStakingStore } from '@/store/stakingStore';
import { useWalletStore } from '@/store/walletStore';
import type { NetworkId } from '@/types/network';
import {
  PENDING_TRANSACTION_ALERT,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import { redactError } from '@/utils/logRedaction';
import { showOutcomeToast } from '@/utils/outcomeToast';

const REFRESH_AGAIN_MS = 5000;
let laterRefresh: ReturnType<typeof setTimeout> | null = null;

export interface StakingSubmitTarget {
  networkId: NetworkId;
  address: string;
  accountId: string;
  /** "Stake", "Withdrawal" or "Claim", for the messages. */
  what: 'Stake' | 'Withdrawal' | 'Claim';
}

interface SigningResult {
  signedTransactions?: (string | Uint8Array | null)[];
  lapseEpoch?: number;
}

export function useStakingSubmit(target: StakingSubmitTarget) {
  const navigation = useNavigation();
  const loadMyStakes = useStakingStore((s) => s.loadMyStakes);
  const loadValidators = useStakingStore((s) => s.loadValidators);

  return useCallback(
    async (raw: unknown): Promise<boolean> => {
      const { networkId, address, accountId, what } = target;
      const title = `${what} failed`;
      const result = raw as SigningResult | undefined;
      const slots = result?.signedTransactions;
      if (!slots || slots.length === 0 || slots.some((s) => s == null)) {
        Alert.alert(
          title,
          'The wallet declined to sign part of this group, so nothing was submitted.'
        );
        return false;
      }
      const signed = slots.map((s) =>
        typeof s === 'string'
          ? new Uint8Array(Buffer.from(s, 'base64'))
          : (s as Uint8Array)
      );
      const service = NetworkService.getInstance(networkId);
      // Refresh now and again later, and open My stakes: the end of the
      // flow for any send that may have reached the network.
      const leave = () => {
        const refresh = () => {
          void loadMyStakes(address, { force: true });
          void loadValidators({ force: true });
          const store = useWalletStore.getState();
          void store.loadAccountBalance(accountId, true);
          void store.refreshAllBalances({ force: true });
        };
        refresh();
        // Outlives this screen, which the navigation reset below removes.
        if (laterRefresh) clearTimeout(laterRefresh);
        laterRefresh = setTimeout(() => {
          laterRefresh = null;
          refresh();
        }, REFRESH_AGAIN_MS);

        navigation.dispatch((state) =>
          CommonActions.reset({
            ...state,
            routes: [
              { name: 'HomeMain' },
              { name: 'Staking', params: { tab: 'stakes' } },
            ],
            index: 1,
          } as Parameters<typeof CommonActions.reset>[0])
        );
      };
      let txId: string;
      let confirmed: boolean;
      try {
        // A lock or background after signing withholds the send, and so
        // does a network switch since the build. No await between these
        // checks and the submit call.
        if (flowLapsedSince(result?.lapseEpoch)) {
          Alert.alert(FLOW_LAPSE_TITLE, FLOW_WITHHELD_BEFORE_SEND_MESSAGE);
          return false;
        }
        assertActiveNetwork(networkId);
        ({ txId, confirmed } = await service.submitTransaction(signed));
      } catch (error) {
        console.error(`[staking] ${what} submit failed:`, redactError(error));
        if (error instanceof NetworkChangedError) {
          Alert.alert(title, error.message);
          return false;
        }
        const unsettled = toUnsettledTransactionAlert(error);
        if (unsettled) {
          // It may still be committed: never offer to send it again.
          Alert.alert(unsettled.title, unsettled.message);
          leave();
          return true;
        }
        const { message } = toErrorAlert(error, {
          fallbackMessage: `The ${what.toLowerCase()} wasn't sent.`,
        });
        Alert.alert(title, message);
        return false;
      }

      const short =
        txId.length > 12 ? `${txId.slice(0, 6)}...${txId.slice(-6)}` : txId;
      showOutcomeToast(
        confirmed
          ? {
              type: 'success',
              text1: `${what} confirmed`,
              text2: `Transaction ${short}`,
              visibilityTime: 4500,
              position: 'top',
            }
          : {
              type: 'info',
              text1: PENDING_TRANSACTION_ALERT.title,
              text2: `Transaction ${short} may still be committed. Check its status in your transaction history.`,
              visibilityTime: 6000,
              position: 'top',
            }
      );

      leave();
      return true;
    },
    [target, loadMyStakes, loadValidators, navigation]
  );
}
