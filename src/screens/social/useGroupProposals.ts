import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { Alert } from 'react-native';
import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { readAuthAddress } from '@/services/messaging/chatKeyRecords';
import { blockTime } from '@/services/messaging/groups/blockTime';
import { onGroupSessionCleared } from '@/services/messaging/groups/session';
import { checkSend } from '@/services/messaging/groups/sendReads';
import { proposalBytes } from '@/services/messaging/groups/groupKeys';
import {
  classifyProposal,
  type ProposalView,
} from '@/services/messaging/groups/proposalShape';
import type { ProposalNote } from '@/services/messaging/groups/types';
import { MessageFeeChangedError } from '@/services/messaging/types';
import { isSigningCanceled } from '@/services/auth/userRejection';
import { FreshAuthError } from '@/services/secure/freshAuth';
import { isPostQuantumRecord } from '@/services/secure/falcon/postQuantum';
import {
  AccountType,
  LedgerAccountError,
  type AccountBalance,
  type AccountMetadata,
  type AssetBalance,
  type AssetParams,
} from '@/types/wallet';
import { useWalletStore } from '@/store/walletStore';
import type { GroupRow } from '@/store/groupsStore';
import { formatBaseUnitsToAmount } from '@/utils/bigint';
import { safeDappText } from '@/utils/dappText';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';

export const groupNetwork = () =>
  NetworkService.getInstance(messagingNetworkId());
export const voi = (amount: number | bigint) =>
  formatBaseUnitsToAmount(amount, 6) + ' VOI';
export const byteCount = (text: string) =>
  new TextEncoder().encode(text).length;

export interface ProposalDraft {
  account: string;
  group: string;
  txns: readonly algosdk.Transaction[];
  description: string;
  window: 1 | 2;
  change?: Uint8Array;
  current?: Uint8Array;
}
const drafts = new Map<string, ProposalDraft>();
onGroupSessionCleared((account) => {
  for (const [id, draft] of drafts)
    if (!account || account === draft.account) drafts.delete(id);
});
export function holdDraft(draft: ProposalDraft) {
  const id = draft.txns[0].txID();
  drafts.set(id, draft);
  return () => {
    if (drafts.get(id) === draft) drafts.delete(id);
  };
}
export function readDraft(id: string, group: string, account: string) {
  const draft = drafts.get(id);
  if (draft?.group === group && draft.account === account) return draft;
}
export function decodePayment(
  group: string,
  txns: readonly (algosdk.Transaction | Uint8Array)[],
  minFee: bigint
) {
  const config = getNetworkConfig(messagingNetworkId());
  return classifyProposal(txns, {
    group,
    genesisID: config.genesisId,
    genesisHash: algosdk.base64ToBytes(config.genesisHash),
    minFee,
  });
}

export function useGroupBalance(row: GroupRow | null, ready: boolean) {
  const group = ready && row?.members ? row.group : undefined;
  const sent = row?.proposals
    .filter((p) => p.status === 'sent' || p.status === 'changed')
    .map((p) => p.view.id)
    .join(',');
  const [balance, setBalance] = useState<AccountBalance>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(
    () => ({ group, sent, attempt }),
    [group, sent, attempt]
  );
  useFocusEffect(
    useCallback(() => {
      const { group } = request;
      if (!group) return;
      let active = true;
      setFailed(false);
      void groupNetwork()
        .getAccountBalance(group)
        .then(
          (value) => {
            if (active) setBalance(value);
          },
          () => {
            if (active) setFailed(true);
          }
        );
      return () => {
        active = false;
      };
    }, [request])
  );
  return {
    balance: balance?.address === group ? balance : undefined,
    failed,
    retry: () => setAttempt((t) => t + 1),
  };
}

export function useChangeFee(ready: boolean) {
  const [fee, setFee] = useState<bigint | null>();
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ ready, attempt }), [ready, attempt]);
  useFocusEffect(
    useCallback(() => {
      if (!request.ready) return;
      let active = true;
      setFee(undefined);
      void groupNetwork()
        .getSuggestedParams()
        .then(
          (p) => {
            if (active) setFee(BigInt(p.minFee));
          },
          () => {
            if (active) setFee(null);
          }
        );
      return () => {
        active = false;
      };
    }, [request])
  );
  return { fee, retryFee: () => setAttempt((n) => n + 1) };
}

export function balanceReason(
  balance: AccountBalance | undefined,
  fee: bigint | null | undefined
) {
  if (fee === null) return "Couldn't read the fee. Try again.";
  if (!balance || fee === undefined) return 'Checking the group balance...';
  const missing = BigInt(balance.minBalance) + fee - BigInt(balance.amount);
  if (missing > 0n)
    return `The group needs ${voi(missing)} more to change members.`;
}

export const approvalCopy = {
  changed:
    "Your signing key has changed, so you can't approve for this group yet.",
  unsupported: "This account can't approve for groups yet.",
  approved: 'You approved.',
  unknown:
    "This proposal can't be shown in this version. Update the app to see it.",
  checking: 'Checking your signing key...',
  unavailable: "Couldn't check your signing key.",
};
export type ApprovalReason = keyof typeof approvalCopy;
interface KeyCheck {
  address: string;
  signer: string;
  auth: string | null;
}
interface ApprovalInputs {
  row: GroupRow | null;
  address: string;
  signer?: string;
  record?: AccountMetadata;
}
function approvalReason(
  { row, address, signer, record }: ApprovalInputs,
  checked: KeyCheck | undefined
): ApprovalReason | undefined {
  const auth =
    checked?.address === address && checked.signer === signer
      ? checked.auth
      : undefined;
  if (row?.alerts.some((a) => a.kind === 'self')) return 'changed';
  if (!signer || auth === undefined) return 'checking';
  if (!auth) return 'unavailable';
  if (auth !== signer) return 'changed';
  if (
    !record ||
    (record.type !== AccountType.STANDARD &&
      record.type !== AccountType.LEDGER) ||
    isPostQuantumRecord(record)
  )
    return 'unsupported';
}

export function useApprovalCheck(
  row: GroupRow | null,
  address: string,
  ready: boolean
) {
  const signer =
    ready && row?.membership === 'member' && row.historyStatus === 'ok'
      ? row?.members?.find((m) => m.account === address)?.signer
      : undefined;
  const accounts = useWalletStore((s) => s.wallet?.accounts);
  const record = accounts?.find((a) => a.address === signer);
  const [checked, setChecked] = useState<KeyCheck>();
  const read = useRef<Promise<KeyCheck> | undefined>(undefined);
  const inputs = useRef<ApprovalInputs>({ row, address, signer, record });
  useLayoutEffect(() => {
    inputs.current = { row, address, signer, record };
  }, [row, address, signer, record]);
  const round = row?.proposalRound;
  const request = useMemo(
    () => ({ signer, round, address }),
    [signer, round, address]
  );
  // Every round reads the key again, every few seconds. The last answer stays
  // until the new one is in, so that buttons and text don't move each time.
  useFocusEffect(
    useCallback(() => {
      const { address, signer } = request;
      if (!signer) {
        setChecked(undefined);
        return;
      }
      let active = true;
      const current = readAuthAddress(address, { fresh: true })
        .catch(() => null)
        .then((auth) => ({ address, signer, auth }));
      read.current = current;
      void current.then((answer) => {
        if (active) setChecked(answer);
      });
      return () => {
        active = false;
        read.current = undefined;
      };
    }, [request])
  );
  useFocusEffect(useCallback(() => () => setChecked(undefined), []));
  /** Waits for the newest read, where `reason` may still show the last one. */
  const check = useCallback(async () => {
    const answer = await read.current;
    return approvalReason(inputs.current, answer);
  }, []);
  return {
    reason: approvalReason({ row, address, signer, record }, checked),
    check,
  };
}

export function useApprovalReason(
  row: GroupRow | null,
  address: string,
  ready: boolean
) {
  return useApprovalCheck(row, address, ready).reason;
}

export function usePaymentSignal() {
  const current = useRef<AbortSignal | undefined>(undefined);
  useFocusEffect(
    useCallback(() => {
      const controller = new AbortController();
      current.current = controller.signal;
      return () => controller.abort();
    }, [])
  );
  return current;
}

export async function noteFee(
  account: string,
  group: string,
  body: ProposalNote
) {
  const { quote } = await checkSend(
    account,
    group,
    proposalBytes(body).length - 1
  );
  return quote.total;
}

function errorMessage(error: unknown): string {
  return error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : '';
}

export function errorDetails(error: unknown): string {
  const message = errorMessage(error);
  const cause =
    error && typeof error === 'object' && 'cause' in error
      ? error.cause
      : undefined;
  const causeMessage = cause instanceof Error ? errorMessage(cause) : '';
  const name =
    typeof error === 'object' &&
    error !== null &&
    typeof error.constructor === 'function'
      ? error.constructor.name
      : '';
  const text = typeof error === 'string' ? error : '';
  let reason = message || text || name || 'Unknown error';
  if (causeMessage && causeMessage !== message) reason += ` (${causeMessage})`;
  return reason.length > 200 ? reason.slice(0, 197) + '...' : reason;
}

function paymentErrorMessage(error: unknown) {
  const message = errorMessage(error);
  if (/locked|session unavailable/i.test(message))
    return 'Your wallet is locked. Unlock it and try again.';
  if (/Group signing key or history unavailable/i.test(message))
    return "This group isn't ready on this device yet. Try again in a moment.";
  if (/signing key|software key/i.test(message)) return approvalCopy.changed;
  if (/no longer available|already|Group changed|not joined/i.test(message))
    return 'This proposal is no longer available.';
  if (/waiting for confirmation/i.test(message))
    return 'Waiting for confirmation.';
  if (
    /check your connection|timed out|network request failed|failed to fetch|network error|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|getaddrinfo|unable to connect|internet connection appears to be offline/i.test(
      message
    )
  )
    return 'Check your connection and try again.';
  return `Something went wrong. Nothing was approved or sent.\n\nDetails: ${errorDetails(error)}`;
}

export function paymentError(
  error: unknown,
  feeChanged?: (fee: bigint) => void
) {
  if (error instanceof MessageFeeChangedError) {
    feeChanged?.(error.fee);
    Alert.alert(
      'Fee Changed',
      `The new total is ${voi(error.fee)}. Check the fee and try again.`
    );
    return;
  }
  const pending = toUnsettledTransactionAlert(error);
  if (pending) {
    Alert.alert(pending.title, pending.message);
    return;
  }
  if (
    isSigningCanceled(error) ||
    (error instanceof FreshAuthError && error.code === 'cancelled')
  )
    return;
  if (error instanceof LedgerAccountError) {
    Alert.alert('Group payment', error.message);
    return;
  }
  Alert.alert('Group payment', paymentErrorMessage(error));
}

export function useProposalWindow(
  view: Pick<ProposalView, 'firstValid' | 'lastValid'>,
  round: number | undefined,
  at: number | undefined,
  tick: boolean
) {
  const [seconds, setSeconds] = useState(2.74);
  const [now, setNow] = useState(Date.now);
  const [origin] = useState(Date.now);
  useEffect(() => {
    let active = true;
    void blockTime().then((value) => {
      if (active) setSeconds(value);
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!tick) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [tick]);
  const when = (target: bigint) =>
    (at ?? origin) +
    (Number(target) - (round ?? Number(view.firstValid))) * seconds * 1000;
  const date = (target: bigint) =>
    new Date(when(target)).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  const left = Math.max(0, Math.ceil((when(view.lastValid) - now) / 1000));
  const end = date(view.lastValid);
  return {
    end,
    range: `Sends between about ${date(view.firstValid)} and ${end}`,
    countdown: `Expires in about ${Math.floor(left / 60)} min ${left % 60} sec`,
  };
}

export function assetName(asset: AssetParams & Partial<AssetBalance>) {
  return (
    safeDappText(asset.name) ||
    safeDappText(asset.unitName) ||
    safeDappText(asset.symbol)
  );
}
export function paymentAmount(
  view: ProposalView,
  balance?: AccountBalance,
  optIn?: AssetParams
) {
  if (view.kind === 'pay') return voi(view.amount);
  const asset = balance?.assets.find((a) =>
    view.kind === 'arc200'
      ? a.assetType === 'arc200' &&
        (a.contractId ?? a.assetId) === view.contractId
      : a.assetType !== 'arc200' && a.assetId === view.assetId
  );
  const label =
    view.kind === 'arc200'
      ? 'ARC-200 #' + view.contractId
      : 'ASA #' + view.assetId;
  if (view.kind === 'optIn')
    return 'Add ' + (optIn ? assetName(optIn) + ' ' : '') + label;
  if (!asset) return view.amount.toString() + ' base units · ' + label;
  return `${formatBaseUnitsToAmount(view.amount, asset.decimals)} ${assetName(asset)} · ${label}`;
}
