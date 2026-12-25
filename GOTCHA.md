# React Native + Zustand Gotchas

This document captures critical lessons learned during development to prevent future bugs and infinite loops.

## 📦 Android R8: React Native ships proguard rules it never applies

**Problem**: React Native 0.81.5 contains three ProGuard rule files, but wires up only **one**.

| File                                                                     | Wired in?                                                         |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `ReactAndroid/proguard-rules.pro`                                        | ✅ `consumerProguardFiles` at `ReactAndroid/build.gradle.kts:504` |
| `ReactAndroid/src/main/java/com/facebook/react/bridge/reactnative.pro`   | ❌ referenced by no gradle script                                 |
| `ReactAndroid/src/main/java/com/facebook/hermes/reactexecutor/fbjni.pro` | ❌ referenced by no gradle script                                 |

Reading those filenames and assuming their rules are active is the trap. They are dead files — **this app must supply their rules itself**, which it does via `extraProguardRules` in `app.config.js` (TASK-209 / PLAN-267).

**What breaks if they go missing** (R8 only runs in release builds, so none of this shows up in development):

- **`fbjni.pro` — `com.facebook.jni.HybridData`** is resolved by _field name_ from C++. If R8 renames it, JNI init fails. `react-native-nitro-modules` carries unannotated `mHybridData` fields, so `react-native-quick-crypto` is directly exposed.
- **`reactnative.pro` — `**$$ReactModuleInfoProvider`** is loaded via `Class.forName` by `react-native-gesture-handler` and `@react-native-async-storage/async-storage`, whose fallback path reads the `@ReactModule` annotation reflectively. A stripped annotation is a **crash at launch**, not a degradation.
- **`reactnative.pro` — `**$$PropsSetter`** is loaded via `Class.forName` by `ViewManagerPropertyUpdater`. `@react-native-community/slider` is a `SimpleViewManager`, _not_ a `NativeModule`, so RN's blanket `NativeModule` keep does not cover it.

**Also worth knowing**:

- **Resource shrinking needs no hand-written `keep.xml`.** Expo's bundler emits an exhaustive one — `bundleCommand = "export:embed"` → `@expo/cli` `persistMetroAssets.js` `createKeepFileAsync` writes `<res>/raw/keep.xml` listing every Metro asset. Do not hand-author one.
- **Silent failure mode**: if R8 strips the Nitro path, `src/services/secure/scryptKdf.ts`'s KAT parity gate falls back to `@noble` — correct, but far slower, and it logs nothing. A sluggish unlock is the only symptom.
- **`/android` is gitignored.** Build config must go through `app.config.js`; editing `android/gradle.properties` is invisible to EAS, which regenerates the project from the prebuild template.

## 🔄 Infinite Loop Issues

### ❌ NEVER: Use Object Destructuring with Zustand Selectors

**Problem**: Object destructuring from Zustand store creates new objects on every render, causing infinite re-render loops.

```typescript
// ❌ BAD - Creates new object every render
const { prop1, prop2, prop3 } = useWalletStore();
const { initialize, wallet } = useWalletStore();
```

**Error Messages You'll See**:

- `ERROR The result of getSnapshot should be cached to avoid an infinite loop`
- `ERROR Maximum update depth exceeded`
- `ErrorBoundary caught an error: Maximum update depth exceeded`

**Solution**: Use individual selectors instead:

```typescript
// ✅ GOOD - Stable references
const prop1 = useWalletStore((state) => state.prop1);
const prop2 = useWalletStore((state) => state.prop2);
const prop3 = useWalletStore((state) => state.prop3);
```

### ❌ NEVER: Return New Objects from Store Selectors

**Problem**: Store selectors that return new objects (even with the same data) cause infinite re-renders.

```typescript
// ❌ BAD - Returns new object every time
export const useBadHook = () =>
  useWalletStore((state) => ({
    balance: state.balance,
    isLoading: state.isLoading,
    reload: () => state.loadBalance(),
  }));
```

**Solution**: Use caching to return stable object references:

```typescript
// ✅ GOOD - Cached result with stable references
const resultCache = new Map();

export const useGoodHook = (accountId: string) =>
  useWalletStore((state) => {
    const accountState = state.accountStates[accountId];

    // Only create new object if data actually changed
    const cached = resultCache.get(accountId);
    if (cached && cached.accountState === accountState) {
      return cached.result;
    }

    const result = Object.freeze({
      balance: accountState.balance,
      isLoading: accountState.isLoading,
      reload: () => state.loadBalance(accountId),
    });

    resultCache.set(accountId, { accountState, result });
    return result;
  });
```

## 🔢 BigInt and Transaction Amount Issues

### ❌ NEVER: Use Logical OR (`||`) with BigInt Values

**Problem**: Logical OR can coerce BigInt values to numbers, causing precision loss or incorrect fallback behavior.

```typescript
// ❌ BAD - Can coerce BigInt to number
amount: txn['payment-transaction']?.amount || 0;
```

**Solution**: Use nullish coalescing (`??`) to preserve BigInt types:

```typescript
// ✅ GOOD - Preserves BigInt values
amount: txn['payment-transaction']?.amount ?? 0;
```

### ❌ NEVER: Assume Transaction Data Structure

**Problem**: Algorand transactions have different structures based on type. Assuming a single structure can lead to missing data.

```typescript
// ❌ BAD - Misses type-specific data
amount: txn['payment-transaction']?.amount ||
  txn['asset-transfer-transaction']?.amount ||
  0;
```

**Solution**: Explicitly check transaction types:

```typescript
// ✅ GOOD - Type-specific extraction
let amount: number | bigint = 0;
if (txn['tx-type'] === 'pay' && txn['payment-transaction']) {
  amount = txn['payment-transaction'].amount ?? 0;
} else if (txn['tx-type'] === 'axfer' && txn['asset-transfer-transaction']) {
  amount = txn['asset-transfer-transaction'].amount ?? 0;
}
```

## 🎯 Async Function Issues

### ❌ NEVER: Use `await` in Non-Async Functions

**Problem**: Using `await` without marking the function as `async` causes syntax errors.

```typescript
// ❌ BAD - Syntax error
const resetForm = () => {
  // ...
  await Promise.allSettled([reloadBalance()]);
};
```

**Solution**: Mark functions as `async` and handle async calls in event handlers properly:

```typescript
// ✅ GOOD - Properly marked as async
const resetForm = async () => {
  // ...
  await Promise.allSettled([reloadBalance()]);
};

// ✅ GOOD - Non-blocking call in event handler
onPress: () => {
  resetForm();
};
```

## 🛡️ Best Practices to Follow

### 1. Store Selectors

- Always use individual selectors: `useStore(state => state.prop)`
- Never destructure: `const { prop } = useStore()`
- Cache objects returned from selectors using Maps or module-level variables
- Use `Object.freeze()` on cached objects to ensure immutability

### 2. Type Safety with BigInt

- Use `number | bigint` types for Algorand amounts
- Prefer nullish coalescing (`??`) over logical OR (`||`)
- Always handle both number and BigInt cases in utility functions

### 3. Async Operations

- Mark functions as `async` when using `await`
- Use non-blocking calls in UI event handlers when appropriate
- Handle Promise rejections with proper error boundaries

### 4. Transaction Parsing

- Always check transaction type (`tx-type`) before accessing type-specific fields
- Use explicit conditionals rather than chained logical operators
- Preserve original data types (especially BigInt) throughout the parsing chain

## 🔍 Debugging Tips

### Identifying Infinite Loops

1. Look for "getSnapshot should be cached" errors
2. Check for object destructuring from store hooks
3. Use React DevTools Profiler to find components that re-render constantly
4. Add console.logs to selectors to see if they're being called repeatedly

### Finding BigInt Issues

1. Check for `|| 0` patterns in amount handling
2. Look for missing `??` operators with algosdk responses
3. Verify type annotations include `bigint` where needed
4. Test with large transaction amounts that would expose precision issues

## 🚨 Code Review Checklist

Before merging any PR, check for:

- [ ] No object destructuring from Zustand store hooks
- [ ] All store selectors return stable references
- [ ] Async functions are properly marked with `async` keyword
- [ ] BigInt values use nullish coalescing (`??`) instead of logical OR (`||`)
- [ ] Transaction parsing checks types explicitly
- [ ] No new objects created in store selectors without caching

## 📚 Related Documentation

- [Zustand Best Practices](https://docs.pmnd.rs/zustand/guides/prevent-rerenders-with-use-shallow)
- [React 18 Strict Mode](https://react.dev/reference/react/StrictMode)
- [Algorand Transaction Types](https://developer.algorand.org/docs/get-details/transactions/)
- [BigInt in JavaScript](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt)

---

_Last Updated: September 2025_
_If you encounter similar issues, please update this document with new learnings._

## Networks are data

- Add network identity, endpoints, explorer paths and capabilities in `src/services/network/config.ts`. Derive URI and WalletConnect identities from that registry; never maintain another chain table.
- `networkStore` owns the active id. `NetworkService.getInstance()` resolves it at call time; `getInstance(id)` returns a fixed instance for that id. Do not retain a default instance at module scope or try to switch a service.
- Mimir and name service (Envoi, NFD) instances belong to a network: use `forNetwork(id)` or `getNameProvider(id)` for an explicit target, or `getMimir()` / `getActiveNameProvider()` for the active network. Handle `null` when the capability is absent. Never enable, disable or reconfigure another network's service.
- Fetch transaction parameters through `getSuggestedParams()` / `getTransactionParams()`, which validate the node's genesis hash. A mismatch must propagate as `NetworkIdentityError` before transaction construction proceeds.
- Balance pricing uses `nativePrice`. The cache reader translates older persisted price fields without changing BigInt amounts.
- A feature that serves one network whichever is active (claims, messaging, Mimir lookups) finds it with `networkWithCapability()`, never `DEFAULT_NETWORK_ID`: the default is only the registry's first entry.
- What the person can use follows "Show test networks": mainnets always, a test network only while it is on. Check with `isNetworkAvailable(id)` and list with `getAvailableNetworks()` (or the store's `availableNetworks`); `AVAILABLE_NETWORKS` and `NETWORK_REGISTRY` are every registry entry, test networks included. Anything offered to a dApp (WalletConnect chains) or searched for the person follows the available list; a safety check that must not depend on a test node (`canTransferOwnKey`) reads the mainnets.
- Only a switch the person chooses (the network pill's sheet, Settings > Network, turning test networks off while one is active) goes through `switchNetworkByPerson` and resets navigation to the tab roots. A switch inside a flow (a route gate, a WalletConnect or deep-link review) uses `ensureActiveNetwork` and leaves the screen that asked in place. An in-flow switch closes any tab the new network lacks. Inside Friends, messaging screens close without `messaging` and My Profile closes without `envoi`.
- One network is on screen at a time: every screen shows the active network's data only, and there is no combined view. A switch clears balances, transaction history and claimables for every account in the same turn, before any await; Home reloads on the active account and the active network. Transaction screens (Send, Swap, Receive, Rekey, signing, AssetDetail) show `NetworkBadge` for the network they act on.
- Show a feature only where the active network has its capability, never by naming a network: `visibleTabs()` and `visibleFabItems()` in `navigation/tabVisibility.ts` control the Friends and NFTs tabs and the FAB's Discover, Swap, Claim and Messages items. Friends needs `messaging`, `envoi` or `names`. Messages needs `messaging`. The claims banner needs `claims` and AssetDetail's Swap needs `swap`. A deep link or notification to a hidden tab is refused with a "not available on {name}" alert.
- Rekey status is per network. `rekeyDisplayStatus` holds it by (address, network) for display only; `networkRekeyStatus` is its fetcher, and `useNetworkRekeyStatus(address)` reads every available network. After `invalidateRekeyStatus()` clears it, `store/rekeyRefill.ts` (started at boot) reads every account again on the active network and reloads the active balance. A status that couldn't be read shows "Rekey status unknown", never a blank label. Account Info labels the key type per network with `accountKeyTypeLabel()`, and consults Mimir only when the active network has the `mimir` capability.
- `noNetworkBranches.test.ts` fails on any file that names a network (an id constant, an id literal or an alias lookup) outside the definition sites, `config.ts` and `types/network.ts`. Its `PENDING_FILES` set is empty and stays empty: read what you need from the registry or a capability.
