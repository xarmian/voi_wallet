import algosdk from 'algosdk';

export function addressSpellings() {
  const canonical = algosdk.generateAccount().addr.toString();
  const alternatives = Array.from(
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
    (char) => canonical.slice(0, -1) + char
  ).filter(
    (address) => address !== canonical && algosdk.isValidAddress(address)
  );
  expect(alternatives).toHaveLength(3);
  return { canonical, alternatives };
}
