import { parseArc19Template, resolveArc19Url } from '../arc19';
const reserve = 'EEQYWGGBHRDAMTEVDPVOSDVX3HJQIG6K6IVNR3RXHYOHV64ZWAEISS4CTI';
const cid = 'ipfs://QmQZyq4b89RfaUw8GESPd2re4hJqB8bnm4kVHNtyQrHnnK';
const template = (fields: string) => 'template-ipfs://{ipfscid:' + fields + '}';
const v0 = template('0:dag-pb:reserve:sha2-256');
it('resolves the spec example from a version 0 dag-pb template to the original CIDv0', () => {
  expect(resolveArc19Url(v0, reserve)).toBe(cid);
});
it('builds a base32 CIDv1 for raw and dag-pb templates', () => {
  expect(resolveArc19Url(template('1:raw:reserve:sha2-256'), reserve)).toBe(
    'ipfs://bafkreibbegfrrqj4iydezfi35luq5n6z2mcbxsxsflmo4nz6dr5pxgnqba'
  );
  expect(resolveArc19Url(template('1:dag-pb:reserve:sha2-256'), reserve)).toBe(
    'ipfs://bafybeibbegfrrqj4iydezfi35luq5n6z2mcbxsxsflmo4nz6dr5pxgnqba'
  );
});
it.each(['/arc3.json', '#arc3'])(
  'keeps the path and fragment after the template %s',
  (suffix) => {
    expect(resolveArc19Url(v0 + suffix, reserve)).toBe(cid + suffix);
  }
);
it.each([
  '0:raw:reserve:sha2-256',
  '2:raw:reserve:sha2-256',
  '1:dag-cbor:reserve:sha2-256',
  '1:raw:manager:sha2-256',
  '1:raw:reserve:sha2-512',
])('returns undefined for unsupported template %s', (fields) => {
  expect(resolveArc19Url(template(fields), reserve)).toBeUndefined();
});
it('returns undefined without a valid reserve address', () => {
  expect(resolveArc19Url(v0)).toBeUndefined();
  expect(resolveArc19Url(v0, reserve.slice(0, -1) + 'A')).toBeUndefined();
});
it.each([cid, 'https://example.org'])(
  'returns null for a non-template URL %s',
  (url) => expect(parseArc19Template(url)).toBeNull()
);
