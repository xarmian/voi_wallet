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

import { NetworkService } from '@/services/network';
import { TransactionService, TransactionParams } from '@/services/transactions';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { MultiAccountWalletService } from '@/services/wallet';
import { getSupabaseClient } from '@/services/supabase';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { messagingNetworkId } from './messagingNetwork';
import { withMessagingDeadline } from './requestDeadline';
import { withTimeout } from '@/utils/withTimeout';
import { storedKeyVerdict } from '@/utils/keyIdentity';
import {
  findFalconSigner,
  findOwnKeySigner,
  probeOwnKey,
} from '@/services/wallet/ownKeyCustody';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import { AppLockSignal } from '@/services/secure/appLockState';
import { WalletAccount } from '@/types/wallet';
import {
  isPostQuantumRecord,
  POST_QUANTUM_MESSAGING_COPY,
  POST_QUANTUM_UNAVAILABLE_COPY,
  PostQuantumUnsupportedError,
} from '@/services/secure/falcon/postQuantum';
import {
  Message,
  MessageDirection,
  SendMessageRequest,
  SendMessageResult,
  MESSAGE_FEE_MICRO,
  MESSAGING_KEY_CACHE_TTL_MS,
  MessagingKeyPair,
} from './types';
import {
  encryptMessageV2,
  decryptMessageV2,
  createMessageNoteV2,
  parseMessageNoteAny,
  verifySender,
  extractPublicKeyFromSecret,
} from './crypto';
import {
  deriveChatKey,
  recoverPrevious,
  type KeyRing,
  type RingKey,
} from './chatKeys';
import { readAuthAddress, readChatKeyRecords } from './chatKeyRecords';
import {
  deriveMessagingKeyPairFromSecret,
  deriveSignatureKey,
  getCachedKeyPair,
  getHeldRing,
  holdRing,
  keyCacheClears,
  ringOf,
  clearCachedKey,
  clearAllCachedKeys,
  type HeldRing,
} from './keyDerivation';
import {
  lookupMessagingKey,
  registerMessagingKey,
  isMessagingKeyRegistered,
  getMessagingPublicKey,
} from './keyRegistry';
import { drainByCursor, type DrainStop } from './pagination';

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

/**
 * MessagingService handles all messaging operations.
 * Uses singleton pattern for consistent state.
 */
export class MessagingService {
  private static instance: MessagingService;

  private constructor() {}

  static getInstance(): MessagingService {
    if (!MessagingService.instance) {
      MessagingService.instance = new MessagingService();
    }
    return MessagingService.instance;
  }

  /**
   * Get the message fee in microVOI
   */
  getMessageFee(): number {
    return MESSAGE_FEE_MICRO;
  }

  /**
   * Send an encrypted message to a recipient using v2 encryption.
   *
   * @param request - Message send request containing recipient, content, and sender
   * @param pin - Optional PIN for key decryption
   * @returns Transaction ID and created message object
   * @throws Error if recipient hasn't registered their messaging key
   * @throws MessagingKeyUnavailableError if either key lookup got no answer
   */
  async sendMessage(
    request: SendMessageRequest,
    pin?: string
  ): Promise<SendMessageResult> {
    // Get the current wallet and find the sender account
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const account = wallet.accounts.find(
      (acc) => acc.address === request.senderAddress
    );
    if (!account) {
      throw new Error('Sender account not found');
    }
    // No messaging key derives from a post-quantum account's Falcon entropy.
    if (isPostQuantumRecord(account)) {
      throw new PostQuantumUnsupportedError(POST_QUANTUM_MESSAGING_COPY);
    }

    // Verify sender has registered their messaging key (defense in depth)
    const senderRegistered = await isMessagingKeyRegistered(
      request.senderAddress
    );
    if (!senderRegistered) {
      throw new Error(
        'You must register for encrypted messaging before sending messages. Please enable messaging first.'
      );
    }

    // Look up recipient's messaging public key
    const recipientMessagingKey = await getMessagingPublicKey(
      request.recipientAddress
    );
    if (!recipientMessagingKey) {
      throw new Error(
        'Recipient has not registered for encrypted messaging. They must enable messaging first.'
      );
    }

    // Signs on the messaging network, and only while it is active.
    const networkId = messagingNetworkId();
    assertActiveNetwork(networkId);

    // Get the private key to extract sender's public key
    const privateKey = await AccountSecureStorage.getPrivateKey(
      account.id,
      pin
    );

    try {
      // Extract sender's Ed25519 public key for identification
      const senderPublicKey = extractPublicKeyFromSecret(privateKey);

      // Encrypt the message using v2 scheme
      const encryptedPayload = await encryptMessageV2(
        request.content,
        senderPublicKey,
        recipientMessagingKey
      );

      // Create ARC-2 compliant note
      const noteString = createMessageNoteV2(encryptedPayload);

      // Build transaction params with 0 amount (just paying the fee)
      const params: TransactionParams = {
        from: request.senderAddress,
        to: request.recipientAddress,
        amount: 0,
        note: noteString,
        assetType: 'voi',
        networkId,
      };

      // Send the transaction. `confirmed` reflects whether the note tx actually
      // confirmed within the wait window; propagate it so a submitted-but-
      // unconfirmed message shows as pending instead of a premature "confirmed".
      const { txId, confirmed } = await TransactionService.sendTransaction(
        params,
        account as unknown as WalletAccount,
        pin
      );

      // Create the message object
      const message: Message = {
        id: txId,
        threadId: request.recipientAddress,
        direction: 'sent',
        content: request.content,
        timestamp: encryptedPayload.t,
        // Don't claim confirmation the network hasn't given us; a pending
        // message resolves to confirmed when the thread is next loaded from
        // chain (the receive path parses on-chain txns as confirmed).
        status: confirmed ? 'confirmed' : 'pending',
        fee: MESSAGE_FEE_MICRO,
      };

      return { txId, message };
    } finally {
      // Always zero-fill the private key
      privateKey.fill(0);
    }
  }

  /**
   * Fetch and decrypt messages between user and a specific friend.
   *
   * Uses MIMIR (voiwallet.messages table) for efficient queries,
   * with fallback to indexer if MIMIR is unavailable.
   *
   * @param userAddress - Current user's address
   * @param friendAddress - Friend's address
   * @param messagingKeyPair - User's derived messaging keypair
   * @param limit - Maximum number of messages to fetch
   * @param afterRound - Only fetch messages after this round (for polling new messages)
   * @param beforeRound - Only fetch messages before this round (for loading older messages)
   * @returns Array of decrypted messages sorted by timestamp
   */
  async fetchMessages(
    userAddress: string,
    friendAddress: string,
    messagingKeyPair: MessagingKeyPair,
    limit = 50,
    afterRound?: number,
    beforeRound?: number
  ): Promise<Message[]> {
    const supabase = getSupabaseClient();

    // Try MIMIR first if Supabase is configured
    if (supabase) {
      try {
        const mimirMessages = await this.fetchMessagesFromMimir(
          userAddress,
          friendAddress,
          limit,
          afterRound,
          beforeRound
        );

        return this.decryptMimirMessages(
          mimirMessages,
          userAddress,
          friendAddress,
          messagingKeyPair
        );
      } catch (error) {
        console.warn('MIMIR fetch failed, falling back to indexer:', error);
      }
    }

    // Fallback to indexer
    return this.fetchMessagesFromIndexer(
      userAddress,
      friendAddress,
      messagingKeyPair,
      limit,
      afterRound,
      beforeRound
    );
  }

  /**
   * Fetch messages from MIMIR (voiwallet.messages table)
   */
  private async fetchMessagesFromMimir(
    userAddress: string,
    friendAddress: string,
    limit: number,
    afterRound?: number,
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

    if (afterRound) {
      query = query.gt('round', afterRound);
    }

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
   * Decrypt messages fetched from MIMIR
   */
  private decryptMimirMessages(
    mimirMessages: MimirMessage[],
    userAddress: string,
    friendAddress: string,
    messagingKeyPair: MessagingKeyPair
  ): Message[] {
    const messages: Message[] = [];

    for (const msg of mimirMessages) {
      // Only process v2 messages
      if (msg.version !== 2) {
        console.warn(
          `Skipping v1 message ${msg.txid} - v1 format not supported`
        );
        continue;
      }

      // The note in MIMIR is already decoded (UTF-8 string)
      // We need to convert it back to base64 for parseMessageNoteAny
      const noteBase64 = Buffer.from(msg.note).toString('base64');
      const parsed = parseMessageNoteAny(noteBase64);
      if (!parsed || parsed.version !== 2) {
        continue;
      }

      const payload = parsed.payload;
      const direction: MessageDirection =
        msg.sender === userAddress ? 'sent' : 'received';

      // Verify sender matches payload public key
      if (!verifySender(msg.sender, payload)) {
        console.warn(`Sender verification failed for message ${msg.txid}`);
        continue;
      }

      try {
        const content = decryptMessageV2(payload, messagingKeyPair.secretKey);

        messages.push({
          id: msg.txid,
          threadId: friendAddress,
          direction,
          content,
          timestamp: msg.timestamp * 1000, // Convert seconds to ms
          status: 'confirmed',
          confirmedRound: msg.round,
          fee: MESSAGE_FEE_MICRO,
        });
      } catch (error) {
        console.warn(`Failed to decrypt message ${msg.txid}:`, error);
      }
    }

    // Sort by timestamp (oldest first for chat display)
    return messages.sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Fetch messages from indexer (fallback method)
   */
  private async fetchMessagesFromIndexer(
    userAddress: string,
    friendAddress: string,
    messagingKeyPair: MessagingKeyPair,
    limit: number,
    afterRound?: number,
    beforeRound?: number
  ): Promise<Message[]> {
    const networkService = NetworkService.getInstance(messagingNetworkId());
    const indexer = networkService.getIndexerClient();

    // Fetch payment transactions for the user
    let query = indexer
      .lookupAccountTransactions(userAddress)
      .txType('pay')
      .limit(limit);

    if (afterRound) {
      query = query.minRound(afterRound);
    }

    if (beforeRound) {
      query = query.maxRound(beforeRound - 1);
    }

    const response = await withMessagingDeadline(
      query.do(),
      'messages (indexer)'
    );

    // Filter for transactions between user and friend
    const allTxns = (response.transactions || []).filter((txn) => {
      const receiver = txn.paymentTransaction?.receiver;
      return (
        (txn.sender === userAddress && receiver === friendAddress) ||
        (txn.sender === friendAddress && receiver === userAddress)
      );
    });

    const messages: Message[] = [];

    for (const txn of allTxns) {
      if (!txn.note) continue;
      if (!txn.id) continue;

      const noteBase64 =
        typeof txn.note === 'string'
          ? txn.note
          : Buffer.from(txn.note).toString('base64');

      const parsed = parseMessageNoteAny(noteBase64);
      if (!parsed) continue;

      if (parsed.version !== 2) {
        console.warn(`Skipping v1 message ${txn.id} - v1 format not supported`);
        continue;
      }

      const payload = parsed.payload;
      const direction: MessageDirection =
        txn.sender === userAddress ? 'sent' : 'received';

      if (!verifySender(txn.sender, payload)) {
        console.warn(`Sender verification failed for transaction ${txn.id}`);
        continue;
      }

      try {
        const content = decryptMessageV2(payload, messagingKeyPair.secretKey);

        const confirmedRound = txn.confirmedRound
          ? typeof txn.confirmedRound === 'bigint'
            ? Number(txn.confirmedRound)
            : txn.confirmedRound
          : undefined;
        const fee = txn.fee
          ? typeof txn.fee === 'bigint'
            ? Number(txn.fee)
            : txn.fee
          : MESSAGE_FEE_MICRO;

        messages.push({
          id: txn.id,
          threadId: friendAddress,
          direction,
          content,
          timestamp: txn.roundTime ? txn.roundTime * 1000 : payload.t,
          status: 'confirmed',
          confirmedRound,
          fee,
        });
      } catch (error) {
        console.warn(`Failed to decrypt message ${txn.id}:`, error);
      }
    }

    return messages.sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Fetch all conversations (messages grouped by conversation partner).
   *
   * Uses MIMIR (voiwallet.messages table) for efficient queries,
   * with fallback to indexer if MIMIR is unavailable.
   *
   * @param userAddress - Current user's address
   * @param messagingKeyPair - User's derived messaging keypair
   * @param limit - Maximum number of messages to fetch
   * @param afterId - MIMIR ingestion id to sync after (incremental). Undefined
   *   bootstraps from the newest window.
   * @returns `conversations` (friend address -> messages); `stop`, why the
   *   drain ended ('complete', 'page-cap', or 'stalled-cursor'; see
   *   drainByCursor), where only a stalled drain forbids advancing the durable
   *   cursor; and `maxId`, the greatest MIMIR ingestion id fetched (null when the
   *   source has no ingestion id, e.g. the indexer fallback, so the cursor isn't
   *   advanced).
   */
  async fetchAllConversations(
    userAddress: string,
    messagingKeyPair: MessagingKeyPair,
    limit = 100,
    afterId?: number
  ): Promise<{
    conversations: Map<string, Message[]>;
    stop: DrainStop;
    maxId: number | null;
  }> {
    const supabase = getSupabaseClient();

    // Try MIMIR first if Supabase is configured
    if (supabase) {
      try {
        const { messages, stop, maxId } =
          await this.fetchAllConversationsFromMimir(
            userAddress,
            limit,
            afterId
          );

        return {
          conversations: this.groupAndDecryptMimirMessages(
            messages,
            userAddress,
            messagingKeyPair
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
      messagingKeyPair,
      limit
    );
  }

  /**
   * Fetch all conversations from MIMIR
   */
  private async fetchAllConversationsFromMimir(
    userAddress: string,
    limit: number,
    afterId?: number
  ): Promise<{
    messages: MimirMessage[];
    stop: DrainStop;
    maxId: number | null;
  }> {
    const supabase = getSupabaseClient();
    if (!supabase) {
      throw new Error('Supabase not configured');
    }

    // Bootstrap (afterId undefined): the newest `limit` messages by round, as
    // before. We commit the greatest ingestion id fetched as the durable
    // cursor; older history is loaded on demand via pagination.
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
      return { messages, stop: 'complete', maxId: maxRowId(messages) };
    }

    // Incremental sync: page forward by the BIGSERIAL ingestion id
    // (`id > afterId`, ascending). Ingestion id is assigned in commit order by
    // the sequential Conduit pipeline, so it is a gap-free, monotonic watermark:
    // a row indexed late (even at an earlier round) gets a HIGHER id and is
    // picked up here — unlike a round watermark, which would skip it. Draining
    // oldest-id-first means an early stop (safety cap) only defers newer rows to
    // the next poll rather than dropping older ones.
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
      (row) => row.id
    );
    // Advance only through what we actually fetched; if nothing new, keep the
    // caller's cursor (afterId).
    const maxId = rows.length > 0 ? maxRowId(rows) : afterId;
    return { messages: rows, stop, maxId };
  }

  /**
   * Group and decrypt messages from MIMIR into conversations
   */
  private groupAndDecryptMimirMessages(
    mimirMessages: MimirMessage[],
    userAddress: string,
    messagingKeyPair: MessagingKeyPair
  ): Map<string, Message[]> {
    const conversationMap = new Map<string, Message[]>();

    for (const msg of mimirMessages) {
      // Only process v2 messages
      if (msg.version !== 2) continue;

      // Determine friend address (the other party)
      const friendAddress =
        msg.sender === userAddress ? msg.receiver : msg.sender;
      const direction: MessageDirection =
        msg.sender === userAddress ? 'sent' : 'received';

      // Parse and verify the message
      const noteBase64 = Buffer.from(msg.note).toString('base64');
      const parsed = parseMessageNoteAny(noteBase64);
      if (!parsed || parsed.version !== 2) continue;

      if (!verifySender(msg.sender, parsed.payload)) continue;

      try {
        const content = decryptMessageV2(
          parsed.payload,
          messagingKeyPair.secretKey
        );

        const message: Message = {
          id: msg.txid,
          threadId: friendAddress,
          direction,
          content,
          timestamp: msg.timestamp * 1000, // Convert seconds to ms
          status: 'confirmed',
          confirmedRound: msg.round,
          sourceId: msg.id, // MIMIR ingestion id -> durable sync cursor
          fee: MESSAGE_FEE_MICRO,
        };

        const existing = conversationMap.get(friendAddress) || [];
        existing.push(message);
        conversationMap.set(friendAddress, existing);
      } catch {
        // Skip messages that fail to decrypt
      }
    }

    // Sort messages in each conversation by timestamp
    for (const [addr, msgs] of conversationMap) {
      conversationMap.set(
        addr,
        msgs.sort((a, b) => a.timestamp - b.timestamp)
      );
    }

    return conversationMap;
  }

  /**
   * Fetch all conversations from indexer (fallback method)
   */
  private async fetchAllConversationsFromIndexer(
    userAddress: string,
    messagingKeyPair: MessagingKeyPair,
    limit: number
  ): Promise<{
    conversations: Map<string, Message[]>;
    stop: DrainStop;
    maxId: number | null;
  }> {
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
    const txns = response.transactions || [];

    const conversationMap = new Map<string, Message[]>();

    for (const txn of txns) {
      if (!txn.note) continue;
      if (!txn.id) continue;

      const noteBase64 =
        typeof txn.note === 'string'
          ? txn.note
          : Buffer.from(txn.note).toString('base64');

      const parsed = parseMessageNoteAny(noteBase64);
      if (!parsed || parsed.version !== 2) continue;

      const payload = parsed.payload;
      const direction: MessageDirection =
        txn.sender === userAddress ? 'sent' : 'received';

      let friendAddress: string | undefined;
      if (direction === 'sent') {
        friendAddress = txn.paymentTransaction?.receiver;
      } else {
        friendAddress = txn.sender;
      }

      if (!friendAddress) continue;
      if (!verifySender(txn.sender, payload)) continue;

      try {
        const content = decryptMessageV2(payload, messagingKeyPair.secretKey);

        const confirmedRound = txn.confirmedRound
          ? typeof txn.confirmedRound === 'bigint'
            ? Number(txn.confirmedRound)
            : txn.confirmedRound
          : undefined;
        const fee = txn.fee
          ? typeof txn.fee === 'bigint'
            ? Number(txn.fee)
            : txn.fee
          : MESSAGE_FEE_MICRO;

        const message: Message = {
          id: txn.id,
          threadId: friendAddress,
          direction,
          content,
          timestamp: txn.roundTime ? txn.roundTime * 1000 : payload.t,
          status: 'confirmed',
          confirmedRound,
          fee,
        };

        const existing = conversationMap.get(friendAddress) || [];
        existing.push(message);
        conversationMap.set(friendAddress, existing);
      } catch {
        // Skip messages that fail to decrypt
      }
    }

    // Sort messages in each conversation by timestamp
    for (const [addr, msgs] of conversationMap) {
      conversationMap.set(
        addr,
        msgs.sort((a, b) => a.timestamp - b.timestamp)
      );
    }

    return { conversations: conversationMap, stop: 'complete', maxId: null };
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
    }: { pin?: string; refreshRecords?: boolean } = {}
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

    const held =
      getHeldRing(address, authAddress) ??
      (await this.deriveRing(address, authAddress, pin));
    if (
      !held.revoked &&
      (refreshRecords || held.recordsRead || Date.now() >= held.readRecordsAt)
    ) {
      await withTimeout(
        this.readRecords(held),
        RECORDS_WAIT_MS,
        new Error('Chat key records are late')
      ).catch(() => {
        held.complete = false;
      });
    }
    return ringOf(held);
  }

  /** Derive the keys this device's secrets give, and hold them. */
  private async deriveRing(
    accountAddress: string,
    authAddress: string,
    pin?: string
  ): Promise<HeldRing> {
    const clears = keyCacheClears();
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) throw new Error('No wallet found');
    const { accounts } = wallet;
    const account = accounts.find((acc) => acc.address === accountAddress);
    if (!account) throw new Error('Account not found');

    const falconSigner = findFalconSigner(authAddress, accounts);
    const signer =
      falconSigner ?? (await findOwnKeySigner(authAddress, accounts));
    if (!signer)
      throw new Error("The key that signs for this account isn't here");
    if (falconSigner && !(await whenFalconReady()))
      throw new PostQuantumUnsupportedError(POST_QUANTUM_UNAVAILABLE_COPY);

    const scheme = falconSigner ? 'falcon1024' : 'ed25519';
    const ownKeySigns = !falconSigner && authAddress === accountAddress;
    const readKey = async (id: string) => {
      // The lock may have come since the caller checked. A read now could
      // also prompt for biometrics.
      if (!AppLockSignal.isUnlocked()) throw new Error('The app is locked');
      return AccountSecureStorage.getPrivateKey(id, pin);
    };
    let current: RingKey | undefined;
    let signatureKey: RingKey | undefined;
    let isOwnKeyUnread = false;
    try {
      const authKey = await readKey(signer.id);
      try {
        const kind = falconSigner ? 'falcon' : 'ed25519';
        if (storedKeyVerdict(kind, authKey, authAddress) !== 'match')
          throw new Error("The stored key doesn't match its account");
        // An ed25519 key is stored as its 32-byte seed and its public key.
        const secret = authKey.subarray(0, 32);
        current = deriveChatKey(secret, scheme, accountAddress);
        if (ownKeySigns)
          signatureKey = deriveSignatureKey(authKey, accountAddress);
      } finally {
        authKey.fill(0);
      }

      const ownKey = ownKeySigns ? 'absent' : await probeOwnKey(account);
      if (ownKey === 'present') {
        let key: Uint8Array | undefined;
        try {
          key = await readKey(account.id);
          if (storedKeyVerdict('ed25519', key, accountAddress) === 'match')
            signatureKey = deriveSignatureKey(key, accountAddress);
        } catch {
          isOwnKeyUnread = true;
        } finally {
          key?.fill(0);
        }
      } else {
        isOwnKeyUnread = ownKey === 'unresolved';
      }
    } catch (error) {
      current?.secretKey.fill(0);
      signatureKey?.secretKey.fill(0);
      throw error;
    }

    const ring: HeldRing = {
      accountAddress,
      authAddress,
      scheme,
      current,
      signatureKey,
      recovered: [],
      registered: new Set(),
      complete: false,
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

  /** Read the account's records into a held ring. Never rejects. */
  private readRecords(held: HeldRing): Promise<void> {
    held.recordsRead ??= (async () => {
      try {
        const records = await readChatKeyRecords(held.accountAddress);
        if (held.revoked) return;
        const known = [held.current, ...held.recovered];
        if (held.signatureKey) known.push(held.signatureKey);
        held.recovered.push(...recoverPrevious(known, records));
        held.registered = new Set(records.v1.map(({ pk }) => pk));
        held.complete = !held.isOwnKeyUnread;
        held.readRecordsAt = Infinity;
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
   * Derive the messaging keypair for an account.
   * For software wallets, this happens automatically without user interaction.
   *
   * @param accountAddress - Account address
   * @param pin - Optional PIN for key access
   * @returns Derived messaging keypair
   */
  async deriveMessagingKeyPair(
    accountAddress: string,
    pin?: string
  ): Promise<MessagingKeyPair> {
    // Check cache first
    const cached = getCachedKeyPair(accountAddress);
    if (cached) {
      return cached;
    }

    // Get the wallet and account
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const account = wallet.accounts.find(
      (acc) => acc.address === accountAddress
    );
    if (!account) {
      throw new Error('Account not found');
    }
    // No messaging key derives from a post-quantum account's Falcon entropy.
    if (isPostQuantumRecord(account)) {
      throw new PostQuantumUnsupportedError(POST_QUANTUM_MESSAGING_COPY);
    }

    // Get the private key and derive messaging keypair
    const privateKey = await AccountSecureStorage.getPrivateKey(
      account.id,
      pin
    );

    try {
      return deriveMessagingKeyPairFromSecret(privateKey, accountAddress);
    } finally {
      privateKey.fill(0);
    }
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
   * Register the messaging public key on-chain for an account.
   *
   * @param accountAddress - Account to register
   * @param pin - Optional PIN for transaction signing
   * @returns Transaction ID
   */
  async registerKey(accountAddress: string, pin?: string): Promise<string> {
    // Get the wallet and account
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    if (!wallet) {
      throw new Error('No wallet found');
    }

    const account = wallet.accounts.find(
      (acc) => acc.address === accountAddress
    );
    if (!account) {
      throw new Error('Account not found');
    }

    // Derive the messaging keypair
    const messagingKeyPair = await this.deriveMessagingKeyPair(
      accountAddress,
      pin
    );

    // Register on-chain
    return registerMessagingKey(
      messagingKeyPair.publicKey,
      account as unknown as WalletAccount,
      pin
    );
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
  deriveMessagingKeyPairFromSecret,
  deriveMessagingKeyPairWithSign,
  getCachedKeyPair,
  clearCachedKey,
  clearAllCachedKeys,
  clearMessagingKeyCache,
} from './keyDerivation';
export {
  MessagingKeyUnavailableError,
  lookupMessagingKey,
  registerMessagingKey,
  isMessagingKeyRegistered,
  getMessagingPublicKey,
} from './keyRegistry';
