import { makeAddress } from '@/__tests__/fixtures/algorand';
import { readAppCallMethod } from '../appCallMethod';

const address = makeAddress(1);
const badChecksum = (address[0] === 'A' ? 'B' : 'A') + address.slice(1);

it.each<[string, string[]]>([
  ['cl aim()void', []],
  ['()void', []],
  ['f(uint08)void', ['1']],
  ['claim()', []],
  ['claim()void x', []],
  ['', []],
  ['f(uint64)void', []],
  ['f(uint64)void', ['1', '2']],
  ['f(uint64)void', ['01']],
  ['f(uint64)void', ['+1']],
  ['f(uint64)void', ['-1']],
  ['f(uint64)void', ['1e3']],
  ['f(uint64)void', [' 1']],
  ['f(uint64)void', ['']],
  ['f(uint64)void', ['18446744073709551616']],
  ['f(uint8)void', ['256']],
  ['f(bool)void', ['True']],
  ['f(bool)void', ['1']],
  ['f(address)void', [badChecksum]],
  ['f(string)void', ['x']],
  ['f(byte[])void', ['AQ']],
  ['f((uint64,bool))void', ['1']],
  ['f(account)void', [address]],
  ['f(pay)void', ['1']],
  [`f(${Array(16).fill('uint64').join(',')})void`, Array(16).fill('1')],
])('refuses %s with %j', (signature, args) => {
  expect(readAppCallMethod(signature, args)).toBeNull();
});
