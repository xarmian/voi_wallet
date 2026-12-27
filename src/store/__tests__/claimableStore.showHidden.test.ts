/** The toggle that shows hidden claimable tokens is remembered. */

// Outlives a launch, as storage does.
const mockStored = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStored.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockStored.set(key, value);
    },
    removeItem: async (key: string) => {
      mockStored.delete(key);
    },
  },
}));
jest.mock('@/services/mimir', () => ({
  MimirApiService: {
    forNetwork: () => ({
      getArc200ApprovalsForSpender: async () => ({ approvals: [] }),
    }),
  },
}));
jest.mock('@/services/envoi', () => ({
  EnvoiService: { forNetwork: () => null },
}));

/** The modules as a new launch of the app loads them. */
const launch = () => {
  let app!: {
    store: typeof import('../claimableStore').useClaimableStore;
    runWipeResets: typeof import('@/services/wipe/gate').runWipeResets;
  };
  jest.isolateModules(() => {
    app = {
      store: require('../claimableStore').useClaimableStore,
      runWipeResets: require('@/services/wipe/gate').runWipeResets,
    };
  });
  return app;
};

it('keeps the toggle on over a restart and an account switch, until a wipe', async () => {
  const before = launch();
  await before.store.getState().fetchApprovals('ACCOUNT_A');
  before.store.getState().toggleShowHidden();

  const { store, runWipeResets } = launch();
  expect(store.getState().showHiddenApprovals).toBe(false);
  await store.getState().fetchApprovals('ACCOUNT_A');
  expect(store.getState().showHiddenApprovals).toBe(true);
  await store.getState().fetchApprovals('ACCOUNT_B');
  expect(store.getState().showHiddenApprovals).toBe(true);

  runWipeResets();
  expect(store.getState().showHiddenApprovals).toBe(false);
});
