import { readFileSync } from 'fs';
import path from 'path';
import ts from 'typescript';

// The original 51 source write sites plus eight quarantine/recovery bookkeeping
// writes. TASK-469 moved deleteAccountLocked's two raw deletes and ALL of
// clearAll's raw writes (including the wipe tombstone and the two registry
// removals) onto the bounded wrappers; clearAll now loops, so six textual deletes plus the
// multiRemove collapse into three call sites, which lowers the textual total from
// 64 to 59; the wipe-intent marker (beginWipe, endWipe) adds two bounded sites, and the tombstone and
// registry removals two more, and the verified single-key delete the wipe
// uses for the legacy wallet copy one more: 61; the metadata-only undo that
// restore uses for a record it added without a slot (TASK-504) makes 62; the
// forgotten-PIN step's credential removal (four bounded deletes, TASK-504) and
// the confirmed throttle delete it and setupPin share make 67. The
// found-accounts scan map and notice record (TASK-478) add one bounded set and
// one bounded remove each: 71. deleteAccount's two registry writes moved into
// dropQuarantineRecordsLocked unchanged. The metadata-only undo writes back the
// prior metadata of an id that was listed before the restore (one bounded
// set): 72. The forgotten-PIN step's unlist of quarantined ids writes each
// account-list copy (one bounded secure set, one bounded storage set): 74.
// The release of wallet-owned quarantine ids writes the registry raw, like
// every other registry writer (one set, one remove): 76.
// The key repair writes the account list when a rekeyed record's own entry is
// absent (one bounded storage set): 77.
// 35 now call bounded wrappers, one
// delegates to saveSecret, and 32 remain raw. The unknown journal adds one
// three raw journal sites (write, late-write repair, reset). Counts prevent a
// new raw write in an allowed method from passing.
const IN_SCOPE = new Set([
  'saveSecret',
  'saveSecretV2Checked',
  'migrateLegacyAccountDataLocked',
  'writePendingCreateJournal',
  'getAllAccountIds',
  'addToAccountList',
  'removeFromAccountList',
  'saveMetadata',
  'readStoredPinData',
  'getOrCreateSalt',
  'deleteAccountLocked',
  'clearAll',
  'beginWipe',
  'endWipe',
  'deleteSecureKeyVerified',
  'removeAccountMetadataOnly',
  'removeCredentialForForgottenPin',
  'clearThrottleConfirmed',
  'writeQuarantineScanLocked',
  'writeFoundNoticeSeenLocked',
  'unlistIdsLocked',
  'repairMissingKeyForRestore',
]);
const OUT_OF_SCOPE_CLASSIFIED: Record<string, number> = {
  // The unknown-write journal itself uses its own bounded storage operation.
  writeUnknownSnapshot: 2,
  resetUnknownWrites: 1,
  saveThrottle: 1,
  resetThrottle: 1,
  deletePin: 4,
  setBiometricEnabled: 1,
  isBiometricEnabled: 1,
  setBiometricSecret: 1,
  clearBiometricSecret: 1,
  setPinTimeout: 2,
  getPinTimeout: 2,
  persistPinCredential: 1,
  dropStalePinCopies: 3,
  addQuarantinedIds: 1,
  removeQuarantinedIds: 2,
  releaseWalletOwnedQuarantinedIds: 2,
  setReconcileRecoveryMarker: 1,
  clearReconcileRecoveryMarker: 1,
  recordUnexplainedRemovalsLocked: 1,
  clearUnexplainedRemoval: 2,
  clearUnexplainedRemovals: 1,
  dropQuarantineRecordsLocked: 2,
  markPinSetupPending: 1,
  clearPinSetupPending: 1,
};
const writeRegex =
  /\b(secureStorage|storage)\.(setItem|deleteItem|removeItem|setItemWithAuth|multiSet|multiRemove)\(/g;

function sites(file: string) {
  const source = readFileSync(path.join(__dirname, '..', file), 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const methods: { name: string; start: number; end: number }[] = [];
  function visit(node: ts.Node): void {
    if (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) {
      methods.push({
        name: node.name?.getText(ast) ?? '',
        start: node.getStart(ast),
        end: node.end,
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const nameAt = (at: number) =>
    methods
      .filter((m) => m.start <= at && m.end > at)
      .sort((a, b) => a.end - a.start - (b.end - b.start))[0]?.name ??
    '(top level)';
  return {
    raw: [...source.matchAll(writeRegex)].map((m) => nameAt(m.index!)),
    bounded: [
      ...source.matchAll(
        /this\.bounded(?:SecureSet|SecureDelete|StorageSet|StorageRemove)\(/g
      ),
    ].map((m) => nameAt(m.index!)),
    delegated: [
      ...source.matchAll(/this\.saveSecret\(accountId, secretPayload\)/g),
    ].map((m) => nameAt(m.index!)),
  };
}

test('all original and removal-record write sites stay classified', () => {
  const secure = sites('AccountSecureStorage.ts');
  const pending = sites('pinSetupPending.ts');
  const raw = [...secure.raw, ...pending.raw];
  const bounded = [...secure.bounded, ...pending.bounded];
  expect(raw.length - 3 + bounded.length + secure.delegated.length).toBe(77);
  expect(bounded.length).toBe(43);
  expect(secure.delegated).toEqual(['migrateLegacyAccountDataLocked']);
  expect(bounded.every((method) => IN_SCOPE.has(method))).toBe(true);
  const actual = raw.reduce<Record<string, number>>((counts, method) => {
    counts[method] = (counts[method] ?? 0) + 1;
    return counts;
  }, {});
  expect(actual).toEqual(OUT_OF_SCOPE_CLASSIFIED);
});
