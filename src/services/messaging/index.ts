/**
 * Messaging Service
 *
 * High-level service for sending and receiving E2E encrypted messages
 * using blockchain transaction notes.
 *
 * V2: Uses signature-derived encryption for hardware wallet compatibility
 * and improved security (private key never directly used in ECDH).
 *
 * Message fetching uses MIMIR (voiwallet.messages table) for efficient queries,
 * with fallback to indexer if MIMIR is unavailable.
 */

import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { TransactionService } from '@/services/transactions';
import { senderFeeParams } from '@/services/transactions/pqFees';
import { assertMessagePayment } from './notePayment';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { MultiAccountWalletService } from '@/services/wallet';
import { getSupabaseClient } from '@/services/supabase';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { hasLedgerChatKey, readLedgerChatKey } from './ledgerChatKeyCache';
import {
  LedgerChatKeyLockedError,
  requestLedgerChatKey,
} from './ledgerChatKey';
import { cannotLand } from './cannotLand';
import { chainTxId } from './chainTxId';
import { messagingNetworkId } from './messagingNetwork';
import { turnTaker } from './turnTaker';
import { withMessagingDeadline } from './requestDeadline';
import { errorKind } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';
import { keyKindOf, storedKeyVerdict } from '@/utils/keyIdentity';
import {
  findFalconSigner,
  findLedgerSigner,
  findOwnKeySigner,
  probeOwnKey,
  type OwnKeyAccount,
} from '@/services/wallet/ownKeyCustody';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  AccountType,
  type AccountMetadata,
  type FalconAccountMetadata,
  type WalletAccount,
} from '@/types/wallet';
import {
  POST_QUANTUM_UNAVAILABLE_COPY,
  PostQuantumUnsupportedError,
} from '@/services/secure/falcon/postQuantum';
import {
  ChatKeyOutOfDateError,
  ChatKeyUncheckedError,
  EncryptedMessagePayloadV2,
  Message,
  type MessageFeeQuote,
  OwnChatKeyStatus,
  RegistrationPendingError,
  SendMessageRequest,
  SendMessageResult,
  MESSAGING_KEY_CACHE_TTL_MS,
} from './types';
import {
  encryptMessageV2,
  createMessageNoteV2,
  getPublicKeyFromAddress,
  parseMessageNoteAny,
  verifySender,
} from './crypto';
import {
  decryptWithRing,
  deriveChatKey,
  LEDGER_CHAT_METHOD,
  recoverPrevious,
  type ChatKeyScheme,
  type KeyRing,
  type RingKey,
} from './chatKeys';
import {
  chatKeyStateOf,
  isNewestFromAnotherKey,
  isRegisteredKey,
  readAuthAddress,
  readChatKeyRecords,
  readChatKeyRecordsAt,
  readChatKeyState,
  type ChatKeyRecords,
} from './chatKeyRecords';
import {
  deriveSignatureKey,
  getHeldRing,
  holdRing,
  keyCacheClears,
  keysOf,
  releaseRing,
  ringOf,
  clearCachedKey,
  clearAllCachedKeys,
  type HeldRing,
  type RecordsRead,
} from './keyDerivation';
import {
  lookupMessagingKey,
  recordConfirmedRegistration,
  isMessagingKeyRegistered,
  MessagingKeyUnavailableError,
} from './keyRegistry';
import {
  awaitedRegistration,
  buildRegistrationGroup,
  checkPendingRegistration,
  settleRegistration,
  type BuiltRegistration,
  type PreparedRegistration,
} from './registration';
import { drainByCursor, type FetchStop } from './pagination';

/**
 * MIMIR messages table row structure
 */
interface MimirMessage {
  id: number;
  sender: string;
  receiver: string;
  txid: string;
  round: number;
  intra: number;
  timestamp: number;
  version: number;
  note: string;
  created_at: string;
}

/** Greatest ingestion id in a batch of MIMIR rows, or null if empty. */
function maxRowId(messages: MimirMessage[]): number | null {
  let max: number | null = null;
  for (const msg of messages) {
    if (max === null || msg.id > max) max = msg.id;
  }
  return max;
}

/**
 * How long a ring waits for the account's records. Past it, messages are read
 * with the keys already held, and a late answer serves the next call.
 */
const RECORDS_WAIT_MS = 3_000;

/** The least time between a failed read and the next one. */
const READ_RETRY_MS = 60_000;

/** How long a confirmed registration is looked for, and how often. */
const REGISTRATION_WAIT_MS = 10_000;
const REGISTRATION_POLL_MS = 2_000;

/** A received message that no key in the ring opened. */
export interface UnreadableMessage {
  message: Omit<Message, 'content'>;
  payload: EncryptedMessagePayloadV2;
}

/** What opening a batch of rows gave. */
interface OpenedRows {
  messages: Message[];
  failed: UnreadableMessage[];
  /**
   * Transactions the account sent, which the chain has confirmed. The sender
   * can't decrypt its own messages, so `messages` doesn't show them.
   */
  confirmedIds: string[];
}

export interface FetchedMessages extends OpenedRows {
  /** Rows the source returned, before any was dropped. */
  fetched: number;
  /** The lowest round among those rows, or null if there were none. */
  oldestRound: number | null;
}

/** Whether a message that was submitted is on chain, or can never be. */
export type SendAnswer =
  | { kind: 'confirmed'; round: number }
  | { kind: 'expired' }
  | { kind: 'unknown' };

export interface FetchedConversations extends Omit<OpenedRows, 'messages'> {
  /** Friend address -> messages, oldest first. */
  conversations: Map<string, Message[]>;
  stop: FetchStop;
  maxId: number | null;
}

/** A transaction that may hold a message, from either source. */
interface ChatRow extends Pick<
  Message,
  'id' | 'confirmedRound' | 'sourceId' | 'fee'
> {
  sender: string;
  receiver: string;
  noteBase64: string;
  /** Milliseconds. The time in the message is used when this is missing. */
  timestamp?: number;
}

function mimirRows(rows: MimirMessage[]): ChatRow[] {
  return rows
    .filter((row) => row.version === 2)
    .map((row) => ({
      id: chainTxId(row.txid),
      sender: row.sender,
      receiver: row.receiver,
      // The note in MIMIR is already decoded (UTF-8 string)
      noteBase64: Buffer.from(row.note).toString('base64'),
      timestamp: row.timestamp * 1000, // Convert seconds to ms
      confirmedRound: row.round,
      sourceId: row.id, // MIMIR ingestion id -> durable sync cursor
    }));
}

function indexerRows(txns: algosdk.indexerModels.Transaction[]): ChatRow[] {
  return txns.flatMap((txn) => {
    const receiver = txn.paymentTransaction?.receiver;
    if (!txn.id || !txn.note || !receiver) return [];
    return {
      id: txn.id,
      sender: txn.sender,
      receiver,
      noteBase64: Buffer.from(txn.note).toString('base64'),
      timestamp: txn.roundTime ? txn.roundTime * 1000 : undefined,
      confirmedRound: txn.confirmedRound
        ? Number(txn.confirmedRound)
        : undefined,
      fee: txn.fee === undefined ? undefined : Number(txn.fee),
    };
  });
}

/**
 * Open the messages in `rows`. Any other note is ignored, and so is a message
 * in `held`, by ID.
 */
async function openRows(
  rows: ChatRow[],
  userAddress: string,
  ring: KeyRing,
  held?: ReadonlySet<string>
): Promise<OpenedRows> {
  const opened: OpenedRows = { messages: [], failed: [], confirmedIds: [] };
  const takeTurns = turnTaker();
  for (const row of rows) {
    await takeTurns();
    const { sender, receiver, noteBase64, timestamp, ...rest } = row;
    const parsed = parseMessageNoteAny(noteBase64);
    if (parsed?.version !== 2 || !verifySender(sender, parsed.payload))
      continue;
    const { payload } = parsed;
    const isSent = sender === userAddress;
    if (isSent) opened.confirmedIds.push(row.id);
    // Only the receiver's keys open a message.
    if ((isSent && receiver !== userAddress) || held?.has(row.id)) continue;

    const message: Omit<Message, 'content'> = {
      ...rest,
      threadId: isSent ? receiver : sender,
      direction: isSent ? 'sent' : 'received',
      timestamp: timestamp ?? payload.t,
      status: 'confirmed',
    };
    const content = decryptWithRing(payload, ring);
    if (content === null) opened.failed.push({ message, payload });
    else opened.messages.push({ ...message, content });
  }
  // Oldest first for chat display
  opened.messages.sort((a, b) => a.timestamp - b.timestamp);
  return opened;
}

/** The messages by conversation partner, oldest first. */
function byFriend({ messages, failed, confirmedIds }: OpenedRows) {
  const conversations = new Map<string, Message[]>();
  for (const message of messages) {
    const thread = conversations.get(message.threadId);
    if (thread) thread.push(message);
    else conversations.set(message.threadId, [message]);
  }
  return { conversations, failed, confirmedIds };
}

const oldestRoundOf = (rounds: (number | bigint | undefined)[]) =>
  rounds.reduce<number | null>((oldest, round) => {
    if (round === undefined) return oldest;
    return oldest === null ? Number(round) : Math.min(oldest, Number(round));
  }, null);

/** The record whose key signs as `address`, if it is on this device. */
async function findSigner(
  address: string,
  accounts: readonly AccountMetadata[]
): Promise<FalconAccountMetadata | OwnKeyAccount | undefined> {
  return (
    findFalconSigner(address, accounts) ??
    (await findOwnKeySigner(address, accounts))
  );
}

/**
 * Whether a record at `address` may hold its own key after all, when
 * `findSigner` found none: to it, a look that failed means no key.
 */
async function mayHoldOwnKey(
  address: string,
  accounts: readonly AccountMetadata[]
): Promise<boolean> {
  const probes = accounts
    .filter((account) => account.address === address)
    .map(probeOwnKey);
  return (await Promise.all(probes)).some((found) => found !== 'absent');
}

const schemeOf = (signer: AccountMetadata): ChatKeyScheme =>
  signer.type === AccountType.FALCON ? 'falcon1024' : 'ed25519';

/** The chat key that `signer`'s stored key gives an account. */
function chatKeyFrom(
  signer: AccountMetadata,
  storedKey: Uint8Array,
  accountAddress: string
): RingKey {
  // An ed25519 key is stored as its 32-byte seed and its public key.
  const secret = storedKey.subarray(0, 32);
  return deriveChatKey(secret, schemeOf(signer), accountAddress);
}

/**
 * Run `derive` on the stored key of `account`, which is zeroed after it. A stored
 * key that is not the one for the account's address is not used.
 */
async function withStoredKey(
  { id, type, address }: AccountMetadata,
  pin: string | undefined,
  derive: (storedKey: Uint8Array) => void
): Promise<void> {
  // The lock may have come since the caller checked. A read now could also
  // prompt for biometrics.
  if (!AppLockSignal.isUnlocked()) throw new Error('The app is locked');
  const storedKey = await AccountSecureStorage.getPrivateKey(id, pin);
  try {
    if (storedKeyVerdict(keyKindOf(type), storedKey, address) === 'match')
      derive(storedKey);
  } finally {
    storedKey.fill(0);
  }
}

/**
 * MessagingService handles all messaging operations.
 * Uses singleton pattern for consistent state.
 */
export class MessagingService {
  private static instance: MessagingService;

  private constructor() {}

  private readonly ledgerUnlocks = new Map<string, Promise<void>>();

  async isLedgerChatKeyLocked(address: string): Promise<boolean> {
    const auth = await readAuthAddress(address);
    const accounts =
      (await MultiAccountWalletService.getCurrentWallet())?.accounts ?? [];
    if (await findSigner(auth, accounts)) return false;
    if (!findLedgerSigner(auth, accounts) || getHeldRing(address, auth))
      return false;
    return !(await hasLedgerChatKey(address, auth));
  }

  unlockLedgerChatKey(address: string, signal?: AbortSignal): Promise<void> {
    const pending = this.ledgerUnlocks.get(address);
    if (pending) return pending;
    const task = (async () => {
      const auth = await readAuthAddress(address, { fresh: true });
      const accounts =
        (await MultiAccountWalletService.getCurrentWallet())?.accounts ?? [];
      if (await findSigner(auth, accounts)) return;
      if (!findLedgerSigner(auth, accounts))
        throw Error("The key that signs for this account isn't here");
      if (!getHeldRing(address, auth))
        await this.deriveRing(address, auth, undefined, { signal });
    })().finally(() => this.ledgerUnlocks.delete(address));
    this.ledgerUnlocks.set(address, task);
    return task;
  }

  static getInstance(): MessagingService {
    if (!MessagingService.instance) {
      MessagingService.instance = new MessagingService();
    }
    return MessagingService.instance;
  }

  /**
   * Base fee and network minimum for pricing a message before encryption.
   * A per-byte transaction fee can raise the base once the payment is built.
   *
   * @throws Error if the fee could not be read
   */
  async getMessageFee(address: string): Promise<MessageFeeQuote> {
    const networkId = messagingNetworkId();
    const { params } = await senderFeeParams(
      NetworkService.getInstance(networkId),
      address,
      networkId
    );
    const minFee = BigInt(params.minFee);
    return { fee: params.flatFee ? BigInt(params.fee) : minFee, minFee };
  }

  /**
   * Send an encrypted message to a recipient using v2 encryption.
   *
   * Both accounts' chat keys are read from the network first, and the message
   * is encrypted to the key that this read gave.
   *
   * @param request - Who sends what to whom, and the fee shown to the user
   * @param pin - Optional PIN for transaction signing
   * @param options.beforeSubmit - Awaited once the message is signed, with the
   *   pending message under its transaction ID. If it rejects, nothing is
   *   submitted.
   * @returns Transaction ID and created message object. The message is pending
   *   when it may have landed, whatever went wrong. So when this rejects,
   *   nothing landed, and nothing can.
   * @throws Error if either account hasn't registered a messaging key
   * @throws ChatKeyUncheckedError if this device cannot check a signature
   * @throws ChatKeyOutOfDateError if either account must register again
   * @throws MessagingKeyUnavailableError if either key could not be read
   * @throws MessageFeeChangedError if the fee is above `request.maxFee`
   */
  async sendMessage(
    request: SendMessageRequest,
    pin?: string,
    options?: { beforeSubmit?: (message: Message) => Promise<void> }
  ): Promise<SendMessageResult> {
    const { senderAddress, recipientAddress, content, maxFee } = request;

    // Get the current wallet and find the sender account
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const account = wallet.accounts.find(
      (acc) => acc.address === senderAddress
    );
    if (!account) {
      throw new Error('Sender account not found');
    }

    // Signs on the messaging network, and only while it is active.
    const networkId = messagingNetworkId();
    assertActiveNetwork(networkId);

    const [sender, recipient] = await Promise.all([
      readChatKeyState(senderAddress, { fresh: true }),
      readChatKeyState(recipientAddress, { fresh: true }),
    ]);
    if (sender.kind === 'none') {
      throw new Error(
        'You must register for encrypted messaging before sending messages. Please enable messaging first.'
      );
    }
    if (sender.kind === 'unchecked') {
      throw new ChatKeyUncheckedError('sender');
    }
    if (sender.kind === 'out-of-date') {
      throw new ChatKeyOutOfDateError('sender');
    }
    if (recipient.kind === 'none') {
      throw new Error(
        'Recipient has not registered for encrypted messaging. They must enable messaging first.'
      );
    }
    if (recipient.kind === 'unchecked') {
      throw new ChatKeyUncheckedError('recipient');
    }
    if (recipient.kind === 'out-of-date') {
      throw new ChatKeyOutOfDateError('recipient');
    }

    // The network may have changed during the reads.
    assertActiveNetwork(networkId);

    // Encrypt the message using v2 scheme
    const encryptedPayload = await encryptMessageV2(
      content,
      getPublicKeyFromAddress(senderAddress),
      recipient.publicKey
    );

    // Build transaction params with 0 amount (just paying the fee)
    const params = {
      from: senderAddress,
      to: recipientAddress,
      amount: 0,
      note: createMessageNoteV2(encryptedPayload),
      payForNoteSize: true as const,
      assetType: 'voi' as const,
      networkId,
    };

    let fee = 0n;
    let message!: Message;
    let isSubmitted = false;
    const beforeSubmit = options?.beforeSubmit;
    try {
      const { txId, confirmed } = await TransactionService.sendTransaction(
        params,
        account as unknown as WalletAccount,
        pin,
        {
          onNetworkSubmit: () => {
            isSubmitted = true;
          },
        },
        {
          allowPostQuantum: true,
          beforeSign: (txns) => {
            if (!AppLockSignal.isUnlocked())
              throw new Error(
                'Your wallet locked before this was signed. Nothing was sent.'
              );
            fee = assertMessagePayment(txns, params, maxFee).fee;
            // From here, since the signed bytes don't always decode.
            message = {
              id: txns[0].txID(),
              threadId: recipientAddress,
              direction: 'sent',
              content,
              timestamp: encryptedPayload.t,
              status: 'pending',
              fee: Number(fee),
              lastValid: Number(txns[0].lastValid),
            };
          },
          beforeSubmit: beforeSubmit && (() => beforeSubmit(message)),
        }
      );
      // Don't claim a confirmation that the network hasn't given for this ID.
      if (confirmed && txId === message.id) {
        const { lastValid: _lastValid, ...sent } = message;
        message = { ...sent, status: 'confirmed' };
      }
    } catch (error) {
      if (!isSubmitted || cannotLand(error)) throw error;
    }
    return { txId: message.id, message };
  }

  /**
   * Look for a submitted message on chain. The indexer gives the match and the
   * round it was read at in one reply, so they can't come from two servers at
   * different heights. Never rejects.
   */
  async readSend({
    id,
    lastValid = Infinity,
  }: Pick<Message, 'id' | 'lastValid'>): Promise<SendAnswer> {
    try {
      const body = await withMessagingDeadline(
        NetworkService.getInstance(messagingNetworkId())
          .getIndexerClient()
          .searchForTransactions()
          .txid(id)
          // The decoder gives an empty list also when the reply has none.
          .doRaw(),
        'sent message (indexer)'
      );
      const reply = JSON.parse(new TextDecoder().decode(body));
      const txns: { id?: string; 'confirmed-round'?: number }[] =
        reply.transactions;
      const round = txns.find((txn) => txn.id === id)?.['confirmed-round'];
      if (round) return { kind: 'confirmed', round };
      const readAt: unknown = reply['current-round'];
      if (!txns.length && typeof readAt === 'number' && readAt > lastValid)
        return { kind: 'expired' };
    } catch (error) {
      console.warn("Couldn't look up a sent message:", errorKind(error));
    }
    return { kind: 'unknown' };
  }

  /**
   * Fetch and decrypt messages between user and a specific friend.
   *
   * Uses MIMIR (voiwallet.messages table) for efficient queries,
   * with fallback to indexer if MIMIR is unavailable.
   *
   * @param userAddress - Current user's address
   * @param friendAddress - Friend's address
   * @param ring - The user's chat keys
   * @param options.limit - Maximum number of messages to fetch
   * @param options.beforeRound - Only fetch messages before this round (for loading older messages)
   * @param options.held - IDs of messages already read, which are left out
   * @returns The decrypted messages sorted by timestamp, and what the fetch
   *   covered. If the ring is revoked by then, nothing was tried.
   */
  async fetchMessages(
    userAddress: string,
    friendAddress: string,
    ring: KeyRing,
    {
      limit = 50,
      beforeRound,
      held,
    }: {
      limit?: number;
      beforeRound?: number;
      held?: ReadonlySet<string>;
    } = {}
  ): Promise<FetchedMessages> {
    const supabase = getSupabaseClient();

    // Try MIMIR first if Supabase is configured
    if (supabase) {
      try {
        const mimirMessages = await this.fetchMessagesFromMimir(
          userAddress,
          friendAddress,
          limit,
          beforeRound
        );

        // Without the ingestion id: these rows are not a sync, and a held id
        // can stand in for the sync cursor.
        const rows = mimirRows(mimirMessages).map(
          ({ sourceId: _sourceId, ...row }) => row
        );
        return {
          ...(await openRows(rows, userAddress, ring, held)),
          fetched: mimirMessages.length,
          oldestRound: oldestRoundOf(mimirMessages.map((msg) => msg.round)),
        };
      } catch (error) {
        console.warn('MIMIR fetch failed, falling back to indexer:', error);
      }
    }

    // Fallback to indexer
    return this.fetchMessagesFromIndexer(
      userAddress,
      friendAddress,
      ring,
      limit,
      beforeRound,
      held
    );
  }

  /**
   * Fetch messages from MIMIR (voiwallet.messages table)
   */
  private async fetchMessagesFromMimir(
    userAddress: string,
    friendAddress: string,
    limit: number,
    beforeRound?: number
  ): Promise<MimirMessage[]> {
    const supabase = getSupabaseClient();
    if (!supabase) {
      throw new Error('Supabase not configured');
    }

    // Build query for messages between user and friend (bidirectional) from voiwallet schema
    let query = supabase
      .schema('voiwallet')
      .from('messages')
      .select('*')
      .or(
        `and(sender.eq.${userAddress},receiver.eq.${friendAddress}),` +
          `and(sender.eq.${friendAddress},receiver.eq.${userAddress})`
      )
      .order('round', { ascending: false })
      .limit(limit);

    if (beforeRound) {
      query = query.lt('round', beforeRound);
    }

    const { data, error } = await withMessagingDeadline(
      query,
      'messages (Mimir)'
    );

    if (error) {
      throw new Error(`MIMIR query failed: ${error.message}`);
    }

    return (data as MimirMessage[]) || [];
  }

  /**
   * Fetch messages from indexer (fallback method)
   */
  private async fetchMessagesFromIndexer(
    userAddress: string,
    friendAddress: string,
    ring: KeyRing,
    limit: number,
    beforeRound?: number,
    held?: ReadonlySet<string>
  ): Promise<FetchedMessages> {
    const networkService = NetworkService.getInstance(messagingNetworkId());
    const indexer = networkService.getIndexerClient();

    // Fetch payment transactions for the user
    let query = indexer
      .lookupAccountTransactions(userAddress)
      .txType('pay')
      .limit(limit);

    if (beforeRound) {
      query = query.maxRound(beforeRound - 1);
    }

    const response = await withMessagingDeadline(
      query.do(),
      'messages (indexer)'
    );

    const txns = response.transactions || [];

    // Filter for transactions between user and friend
    const rows = indexerRows(txns).filter(
      ({ sender, receiver }) =>
        (sender === userAddress && receiver === friendAddress) ||
        (sender === friendAddress && receiver === userAddress)
    );

    return {
      ...(await openRows(rows, userAddress, ring, held)),
      fetched: txns.length,
      oldestRound: oldestRoundOf(txns.map((txn) => txn.confirmedRound)),
    };
  }

  /**
   * Fetch all conversations (messages grouped by conversation partner).
   *
   * Uses MIMIR (voiwallet.messages table) for efficient queries,
   * with fallback to indexer if MIMIR is unavailable.
   *
   * @param userAddress - Current user's address
   * @param ring - The user's chat keys
   * @param limit - Maximum number of messages to fetch
   * @param afterId - MIMIR ingestion id to sync after (incremental). Undefined
   *   reads only the newest `limit` messages.
   * @param held - IDs of messages already read, which are left out
   * @param maxPages - Where an incremental fetch stops with 'page-cap'
   * @returns `conversations` (friend address -> messages); `failed` and
   *   `confirmedIds`, what they leave out; `stop`, why the
   *   fetch ended: 'complete', 'page-cap' or 'stalled-cursor' for a drain (see
   *   drainByCursor), where only a stalled one forbids advancing the durable
   *   cursor, or 'newest-window' when the newest messages fill the limit, so
   *   that older ones may be left; and `maxId`, the greatest MIMIR ingestion id
   *   fetched (null when the source has no ingestion id, e.g. the indexer
   *   fallback, so the cursor isn't advanced).
   */
  async fetchAllConversations(
    userAddress: string,
    ring: KeyRing,
    limit = 100,
    afterId?: number,
    held?: ReadonlySet<string>,
    maxPages?: number
  ): Promise<FetchedConversations> {
    const supabase = getSupabaseClient();

    // Try MIMIR first if Supabase is configured
    if (supabase) {
      try {
        const { messages, stop, maxId } =
          await this.fetchAllConversationsFromMimir(
            userAddress,
            limit,
            afterId,
            maxPages
          );

        return {
          ...byFriend(
            await openRows(mimirRows(messages), userAddress, ring, held)
          ),
          stop,
          maxId,
        };
      } catch (error) {
        console.warn('MIMIR fetch failed, falling back to indexer:', error);
      }
    }

    // Fallback to indexer
    return this.fetchAllConversationsFromIndexer(
      userAddress,
      ring,
      limit,
      held
    );
  }

  /** Try what failed in a fetch again, with a newer ring. */
  async retryFailed(
    { conversations, failed, confirmedIds, ...fetched }: FetchedConversations,
    ring: KeyRing
  ): Promise<FetchedConversations> {
    const messages = [...conversations.values()].flat();
    const stillFailed: UnreadableMessage[] = [];
    const takeTurns = turnTaker();
    for (const row of failed) {
      await takeTurns();
      const content = decryptWithRing(row.payload, ring);
      if (content === null) stillFailed.push(row);
      else messages.push({ ...row.message, content });
    }
    messages.sort((a, b) => a.timestamp - b.timestamp);
    return {
      ...byFriend({ messages, failed: stillFailed, confirmedIds }),
      ...fetched,
    };
  }

  async newestMessageId(userAddress: string): Promise<number | null> {
    const client = getSupabaseClient();
    if (!client) return null;
    const { data, error } = await withMessagingDeadline(
      client
        .schema('voiwallet')
        .from('messages')
        .select('id')
        .or(`sender.eq.${userAddress},receiver.eq.${userAddress}`)
        .order('id', { ascending: false })
        .limit(1),
      'newest message id (MIMIR)'
    );
    return error ? null : (data?.[0]?.id ?? null);
  }

  /**
   * Fetch all conversations from MIMIR
   */
  private async fetchAllConversationsFromMimir(
    userAddress: string,
    limit: number,
    afterId?: number,
    maxPages?: number
  ): Promise<{
    messages: MimirMessage[];
    stop: FetchStop;
    maxId: number | null;
  }> {
    const supabase = getSupabaseClient();
    if (!supabase) {
      throw new Error('Supabase not configured');
    }

    // No afterId: the newest `limit` messages by round, to have those first. A
    // full page may leave older ones, which the caller then drains from 0.
    if (afterId === undefined) {
      const { data, error } = await withMessagingDeadline(
        supabase
          .schema('voiwallet')
          .from('messages')
          .select('*')
          .or(`sender.eq.${userAddress},receiver.eq.${userAddress}`)
          .order('round', { ascending: false })
          .limit(limit),
        'conversations bootstrap (Mimir)'
      );
      if (error) {
        throw new Error(`MIMIR query failed: ${error.message}`);
      }
      const messages = (data as MimirMessage[]) || [];
      const stop = messages.length < limit ? 'complete' : 'newest-window';
      return { messages, stop, maxId: maxRowId(messages) };
    }

    // Incremental sync: page forward by the BIGSERIAL ingestion id
    // (`id > afterId`, ascending). Ingestion id is assigned in commit order by
    // the sequential Conduit pipeline, so it is a gap-free, monotonic watermark:
    // a row indexed late (even at an earlier round) gets a HIGHER id and is
    // picked up here — unlike a round watermark, which would skip it. Draining
    // oldest-id-first means an early stop (page cap) only defers newer rows to
    // the next fetch rather than dropping older ones.
    //
    // OPERATIONAL CAVEAT (backend, not wallet code): steady-state ingestion is
    // Conduit's per-block trigger only, which is safe. Do NOT run the bulk
    // backfill_messages() concurrently with live ingestion — a long backfill
    // transaction can commit LOWER ids after live HIGHER ids, the one way to
    // manufacture a visibility inversion that this id cursor would skip.
    const fetchPage = async (
      cursor: number | undefined
    ): Promise<MimirMessage[]> => {
      const { data, error } = await withMessagingDeadline(
        supabase
          .schema('voiwallet')
          .from('messages')
          .select('*')
          .or(`sender.eq.${userAddress},receiver.eq.${userAddress}`)
          .gt('id', cursor ?? afterId)
          .order('id', { ascending: true })
          .limit(limit),
        'conversations page (Mimir)'
      );
      if (error) {
        throw new Error(`MIMIR query failed: ${error.message}`);
      }
      return (data as MimirMessage[]) || [];
    };

    const { rows, stop } = await drainByCursor(
      limit,
      fetchPage,
      (row) => row.id,
      maxPages
    );
    // Advance only through what we actually fetched; if nothing new, keep the
    // caller's cursor (afterId).
    const maxId = rows.length > 0 ? maxRowId(rows) : afterId;
    return { messages: rows, stop, maxId };
  }

  /**
   * Fetch all conversations from indexer (fallback method)
   */
  private async fetchAllConversationsFromIndexer(
    userAddress: string,
    ring: KeyRing,
    limit: number,
    held?: ReadonlySet<string>
  ): Promise<FetchedConversations> {
    const networkService = NetworkService.getInstance(messagingNetworkId());
    const indexer = networkService.getIndexerClient();

    // The Algorand indexer exposes no ingestion-ordered id, so it can't drive
    // the incremental id cursor. Fall back to a bounded newest-window re-fetch
    // (the newest `limit` pay txns), which is robust to late-indexing within the
    // window. `maxId` is null so the durable MIMIR cursor is left untouched:
    // when MIMIR recovers it resumes from where it left off. Residual: a message
    // indexed late AND older than the window isn't picked up on this fallback
    // path (documented, fallback-only).
    const response = await withMessagingDeadline(
      indexer
        .lookupAccountTransactions(userAddress)
        .txType('pay')
        .limit(limit)
        .do(),
      'conversations (indexer)'
    );
    const rows = indexerRows(response.transactions || []);
    return {
      ...byFriend(await openRows(rows, userAddress, ring, held)),
      stop: 'complete',
      maxId: null,
    };
  }

  /**
   * Check if a transaction note is a valid message note.
   *
   * @param noteBase64 - Base64-encoded note string
   * @returns true if the note is a valid message note
   */
  isMessageTransaction(noteBase64: string): boolean {
    return parseMessageNoteAny(noteBase64) !== null;
  }

  /**
   * The chat keys that read an account's messages: the one its current auth
   * key gives, registered or not, and the earlier ones this device can work
   * out. Reads no stored key while a ring is held.
   *
   * The auth address is read on every call, because a rekey replaces the ring.
   * The records are read once per ring, again a minute or more after a failed
   * read, and when asked. Until they have been read the ring is incomplete.
   *
   * A lock can come at any point, so check `revoked` after every wait.
   *
   * @param opts.pin - Optional PIN for key access
   * @param opts.refreshRecords - Read the records again now
   * @throws MessagingKeyUnavailableError if the auth address can't be read and
   *   no ring is held
   */
  async getKeyRing(
    address: string,
    {
      pin,
      refreshRecords = false,
    }: {
      pin?: string;
      refreshRecords?: boolean;
    } = {}
  ): Promise<KeyRing> {
    let authAddress: string;
    try {
      authAddress = await readAuthAddress(address);
    } catch (error) {
      // Nothing is derived. Keys already held still read what they can, but
      // they may not be all of them.
      const held = getHeldRing(address);
      if (!held) throw error;
      return ringOf(held, false);
    }

    const held = await this.ringFor(address, authAddress, pin);
    if (
      !held.revoked &&
      (refreshRecords || held.recordsRead || Date.now() >= held.readRecordsAt)
    ) {
      await withTimeout(
        this.readRecords(held, pin),
        RECORDS_WAIT_MS,
        new Error('Chat key records are late')
      ).catch(() => {
        held.complete = false;
      });
    }
    return ringOf(held);
  }

  /**
   * The ring held for an account, or a new one. One that was derived before
   * the account's own key came to this device lacks the key it gives.
   */
  private async ringFor(
    address: string,
    authAddress: string,
    pin?: string
  ): Promise<HeldRing> {
    const held = getHeldRing(address, authAddress);
    if (held && !held.hadOwnKey) {
      const wallet = await MultiAccountWalletService.getCurrentWallet();
      if (await mayHoldOwnKey(address, wallet?.accounts ?? []))
        releaseRing(held);
    }
    return (
      getHeldRing(address, authAddress) ??
      this.deriveRing(address, authAddress, pin)
    );
  }

  /** Derive the keys this device's secrets give, and hold them. */
  private async deriveRing(
    accountAddress: string,
    authAddress: string,
    pin?: string,
    device?: { signal?: AbortSignal }
  ): Promise<HeldRing> {
    const clears = keyCacheClears();
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) throw new Error('No wallet found');
    const { accounts } = wallet;
    const account = accounts.find((acc) => acc.address === accountAddress);
    if (!account) throw new Error('Account not found');

    const signer = await findSigner(authAddress, accounts);
    const ledger = signer ? undefined : findLedgerSigner(authAddress, accounts);
    if (!signer && !ledger)
      throw new Error("The key that signs for this account isn't here");
    const scheme = signer ? schemeOf(signer) : 'ed25519';
    if (scheme === 'falcon1024' && !(await whenFalconReady()))
      throw new PostQuantumUnsupportedError(POST_QUANTUM_UNAVAILABLE_COPY);

    const ownKeySigns =
      !!signer && scheme === 'ed25519' && authAddress === accountAddress;
    const keys: { current?: RingKey; signatureKey?: RingKey } = {};
    let hadOwnKey = ownKeySigns;
    let isOwnKeyUnread = false;
    try {
      if (ledger) {
        const cached = await readLedgerChatKey(accountAddress, authAddress);
        if (!cached && !device) throw new LedgerChatKeyLockedError();
        keys.current =
          cached ??
          (await requestLedgerChatKey({
            account: accountAddress,
            auth: authAddress,
            ledger,
            signal: device?.signal,
          }));
      } else if (signer)
        await withStoredKey(signer, pin, (storedKey) => {
          keys.current = chatKeyFrom(signer, storedKey, accountAddress);
          if (ownKeySigns)
            keys.signatureKey = deriveSignatureKey(storedKey, accountAddress);
        });
      if (!keys.current)
        throw new Error("The stored key doesn't match its account");

      const ownKey = ownKeySigns ? 'absent' : await probeOwnKey(account);
      hadOwnKey ||= ownKey !== 'absent';
      isOwnKeyUnread = ownKey === 'unresolved';
      if (ownKey === 'present') {
        try {
          await withStoredKey(account, pin, (storedKey) => {
            keys.signatureKey = deriveSignatureKey(storedKey, accountAddress);
          });
        } catch {
          isOwnKeyUnread = true;
        }
      }
    } catch (error) {
      keys.current?.secretKey.fill(0);
      keys.signatureKey?.secretKey.fill(0);
      throw error;
    }

    const ring: HeldRing = {
      accountAddress,
      authAddress,
      scheme,
      method: ledger ? LEDGER_CHAT_METHOD : scheme,
      current: keys.current,
      signatureKey: keys.signatureKey,
      recovered: [],
      registered: new Set(),
      complete: false,
      hadOwnKey,
      isOwnKeyUnread,
      readRecordsAt: 0,
      // A key that should be here but couldn't be read is tried again soon.
      expiresAt:
        Date.now() +
        (isOwnKeyUnread ? READ_RETRY_MS : MESSAGING_KEY_CACHE_TTL_MS),
      revoked: false,
    };
    return holdRing(ring, clears);
  }

  /** Read the account's records into a held ring (see `recordsRead`). */
  private readRecords(
    held: HeldRing,
    pin?: string
  ): Promise<RecordsRead | undefined> {
    held.recordsRead ??= (async () => {
      try {
        const read = await readChatKeyRecordsAt(held.accountAddress);
        if (held.revoked) return;
        const { records } = read;
        held.recovered.push(...recoverPrevious(keysOf(held), records));
        const isAllRead = await this.addEarlierKeys(held, records, pin);
        if (held.revoked) return;
        held.registered = new Set(records.v1.map(({ pk }) => pk));
        held.complete = isAllRead && !held.isOwnKeyUnread;
        held.readRecordsAt = isAllRead ? Infinity : Date.now() + READ_RETRY_MS;
        return { ...read, isComplete: held.complete };
      } catch {
        held.complete = false;
        held.readRecordsAt = Date.now() + READ_RETRY_MS;
      } finally {
        held.recordsRead = undefined;
      }
    })();
    return held.recordsRead;
  }

  /**
   * Add the registered chat keys that no other key leads to, but whose auth
   * key is on this device, and the keys they lead to in turn.
   *
   * @returns false if one of those auth keys may be here but couldn't be read
   */
  private async addEarlierKeys(
    held: HeldRing,
    records: ChatKeyRecords,
    pin?: string
  ): Promise<boolean> {
    const { accountAddress } = held;
    const isHeld = (pk: string) => keysOf(held).some((key) => key.pk === pk);
    // The current auth key has given its chat key already.
    const tried = new Set([held.authAddress]);
    let isAllRead = true;
    for (const { pk, auth } of records.v3) {
      if (tried.has(auth) || isHeld(pk)) continue;
      tried.add(auth);
      try {
        const wallet = await MultiAccountWalletService.getCurrentWallet();
        if (!wallet) throw new Error('No wallet found');
        const signer = await findSigner(auth, wallet.accounts);
        const keepRegistered = (key: RingKey) => {
          const isRegistered = records.v3.some(
            (record) => record.auth === auth && record.pk === key.pk
          );
          // A revoked ring has already been zeroed.
          if (isRegistered && !isHeld(key.pk) && !held.revoked)
            held.recovered.push(key);
          else key.secretKey.fill(0);
        };
        if (!signer) {
          if (findLedgerSigner(auth, wallet.accounts)) {
            const key = await readLedgerChatKey(accountAddress, auth);
            if (!key) continue;
            keepRegistered(key);
          } else {
            if (await mayHoldOwnKey(auth, wallet.accounts)) isAllRead = false;
            continue;
          }
        } else {
          if (schemeOf(signer) === 'falcon1024' && !(await whenFalconReady()))
            continue;
          if (held.revoked) return false;
          await withStoredKey(signer, pin, (storedKey) =>
            keepRegistered(chatKeyFrom(signer, storedKey, accountAddress))
          );
        }
        if (held.revoked) return false;
        held.recovered.push(...recoverPrevious(keysOf(held), records));
      } catch {
        isAllRead = false;
      }
    }
    return isAllRead;
  }

  /** `readRecords`, in a read that begins after this call. */
  private async refreshRecords(
    held: HeldRing,
    pin?: string
  ): Promise<RecordsRead | undefined> {
    await held.recordsRead;
    return this.readRecords(held, pin);
  }

  /**
   * Whether an account of this wallet has to register a chat key, and what
   * this device can do with the one it has. The key ring and the answer come
   * from the same read of the records.
   *
   * @throws MessagingKeyUnavailableError if what decides it could not be read.
   *   A key that may be missing is never taken as one that is lost.
   */
  async getOwnChatKeyStatus(
    address: string,
    pin?: string
  ): Promise<OwnChatKeyStatus> {
    const awaited = awaitedRegistration(address);
    let auth: string;
    let held: HeldRing;
    try {
      auth = await readAuthAddress(address, { fresh: true });
      held = await this.ringFor(address, auth, pin);
    } catch (error) {
      throw new MessagingKeyUnavailableError(error);
    }
    const read = await this.readRecords(held, pin);
    if (!read || held.revoked) throw new MessagingKeyUnavailableError();

    // Another read settled it, or one was sent, so this one may be too old.
    if (awaitedRegistration(address) !== awaited)
      return this.getOwnChatKeyStatus(address, pin);
    if (awaited && settleRegistration(awaited, read) === 'waiting')
      return { kind: 'waiting' };

    const { records, isComplete } = read;
    const { kind } = chatKeyStateOf(records, auth);
    if (kind === 'none') return { kind };
    const newest = records.v1.at(0) ?? records.v3[0];
    const isReadable = keysOf(held).some(({ pk }) => pk === newest.pk);
    if (!isReadable && !isComplete) throw new MessagingKeyUnavailableError();
    return {
      kind,
      isReadable,
      isRekeyed: auth !== address,
      authChanged: isNewestFromAnotherKey(records, address, auth),
    };
  }

  /**
   * Build the group that publishes an account's current chat key, unless it is
   * published. The group carries the newest key registered before it that this
   * device has, so that the new key leads to it.
   *
   * @throws RegistrationPendingError while one that was sent may still land, or
   *   the records don't show it yet
   * @throws MessagingKeyUnavailableError if anything that decides it could not
   *   be read. A key that may be missing is never taken as one that is lost.
   */
  async prepareRegistration(
    address: string,
    pin?: string
  ): Promise<PreparedRegistration> {
    if ((await checkPendingRegistration(address)) === 'waiting')
      throw new RegistrationPendingError();
    const auth = await readAuthAddress(address, { fresh: true });
    const held = await this.ringFor(address, auth, pin);
    const read = await this.refreshRecords(held, pin);
    if (!read?.isComplete || held.revoked)
      throw new MessagingKeyUnavailableError();
    // One that was confirmed, but that the records don't show yet.
    const awaited = awaitedRegistration(address);
    if (awaited && settleRegistration(awaited, read) === 'waiting')
      throw new RegistrationPendingError();

    const { records } = read;
    const { current, scheme } = held;
    if (isRegisteredKey(records, current.pk, auth)) {
      recordConfirmedRegistration(address, current.pk, records.v1[0].txId);
      return { kind: 'registered' };
    }

    const earlier = records.v1.filter(({ pk }) => pk !== current.pk);
    const [prev] = earlier.flatMap(({ pk }) =>
      keysOf(held).filter((key) => key.pk === pk)
    );
    const built = await buildRegistrationGroup({
      account: address,
      auth,
      next: current,
      scheme,
      method: held.method,
      prev,
    });
    const losesPrevious = earlier.length > 0 && prev?.pk !== earlier[0].pk;
    return { kind: 'built', built, losesPrevious, carriesPrevious: !!prev };
  }

  /**
   * After a registration is confirmed, wait until the records show it, so that
   * a send finds it, and then have the key ring read them again. Running out
   * of time is not an error, and a lock ends the wait.
   */
  async waitForRegistration({
    account,
    pk,
    auth,
  }: Pick<BuiltRegistration, 'account' | 'pk' | 'auth'>): Promise<void> {
    const deadline = Date.now() + REGISTRATION_WAIT_MS;
    const isShown = () =>
      withTimeout(
        readChatKeyRecords(account),
        deadline - Date.now(),
        new Error('Chat key records are late')
      ).then(
        (records) => isRegisteredKey(records, pk, auth),
        () => false
      );
    while (AppLockSignal.isUnlocked() && !(await isShown())) {
      if (Date.now() + REGISTRATION_POLL_MS > deadline) return;
      await new Promise((resolve) => setTimeout(resolve, REGISTRATION_POLL_MS));
    }
    // Whichever one is held now: a rekey may have replaced it.
    const held = getHeldRing(account);
    if (held && AppLockSignal.isUnlocked()) await this.refreshRecords(held);
  }

  /**
   * Check if an account has registered their messaging key on-chain.
   *
   * @param address - Address to check
   * @returns true if registered
   * @throws MessagingKeyUnavailableError if the lookup got no answer
   */
  async isKeyRegistered(address: string): Promise<boolean> {
    return isMessagingKeyRegistered(address);
  }

  /**
   * Look up a user's messaging public key.
   *
   * @param address - Address to look up
   * @returns Messaging key registration or null
   * @throws MessagingKeyUnavailableError if the lookup got no answer
   */
  async lookupKey(address: string) {
    return lookupMessagingKey(address);
  }

  /**
   * Clear cached messaging keys (call on logout or app background).
   *
   * @param address - Optional specific address to clear, or all if not specified
   */
  clearKeyCache(address?: string): void {
    if (address) {
      clearCachedKey(address);
    } else {
      clearAllCachedKeys();
    }
  }
}

// Export singleton instance
export default MessagingService.getInstance();

// Re-export types and utilities for convenience
export * from './types';
export {
  encryptMessageV2,
  decryptMessageV2,
  createMessageNoteV2,
  parseMessageNoteAny,
  verifySender,
  extractPublicKeyFromSecret,
} from './crypto';
export {
  deriveMessagingKeyPairWithSign,
  getCachedKeyPair,
  clearCachedKey,
  clearAllCachedKeys,
  clearMessagingKeyCache,
} from './keyDerivation';
export { readChatKeyState } from './chatKeyRecords';
export { checkPendingRegistration } from './registration';
export {
  MessagingKeyUnavailableError,
  lookupMessagingKey,
  isMessagingKeyRegistered,
  getMessagingPublicKey,
} from './keyRegistry';
