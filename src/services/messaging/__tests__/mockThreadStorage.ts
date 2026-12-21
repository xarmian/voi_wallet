import { randomBytes } from 'crypto';
import { crypto, secureStorage } from '@/platform';

// Keep native secure items separate from the AsyncStorage mock.
export function mockThreadStorage() {
  const items = new Map<string, string>();
  beforeEach(() => {
    items.clear();
    jest
      .spyOn(crypto, 'getRandomBytes')
      .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
    jest
      .spyOn(secureStorage, 'getItem')
      .mockImplementation(async (key) => items.get(key) ?? null);
    jest
      .spyOn(secureStorage, 'setItem')
      .mockImplementation(async (key, value) => {
        items.set(key, value);
      });
    jest.spyOn(secureStorage, 'deleteItem').mockImplementation(async (key) => {
      items.delete(key);
    });
  });
  afterEach(() => jest.restoreAllMocks());
  return items;
}
