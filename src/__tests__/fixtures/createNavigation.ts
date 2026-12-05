export function createNavigation() {
  const listeners = new Map<string, Set<(event: any) => void>>();
  return {
    getState: jest.fn(() => ({ type: 'stack', index: 0, routes: [] })),
    reset: jest.fn(),
    goBack: jest.fn(),
    navigate: jest.fn(),
    dispatch: jest.fn(),
    isFocused: jest.fn(() => true),
    addListener: jest.fn((name: string, listener: (event: any) => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(listener);
      return () => listeners.get(name)!.delete(listener);
    }),
    remove() {
      const event = {
        preventDefault: jest.fn(),
        data: { action: { type: 'POP' } },
      };
      listeners.get('beforeRemove')?.forEach((listener) => listener(event));
      return event;
    },
    focus() {
      listeners.get('focus')?.forEach((listener) => listener(undefined));
    },
  };
}
