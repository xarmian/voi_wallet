import { fetchMetadataDocument } from '../fetchDocument';
const original = global.fetch;
const url = 'https://ipfs.io/ipfs/example';
const request = jest.fn();
beforeEach(() => {
  global.fetch = request;
  request.mockReset();
});
afterEach(() => {
  global.fetch = original;
});
function response(body: string, type = 'application/json', size?: string) {
  const text = jest.fn(async () => body);
  request.mockResolvedValue({
    ok: true,
    headers: { get: (name: string) => (name === 'content-type' ? type : size) },
    text,
  });
  return text;
}
it('returns media for an image content-type without reading the body', async () => {
  const text = response('', 'image/png');
  expect(await fetchMetadataDocument(url)).toEqual({
    kind: 'media',
    contentType: 'image/png',
  });
  expect(text).not.toHaveBeenCalled();
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
});
it('returns media for a large image without applying the metadata size cap', async () => {
  const text = response('', 'image/jpeg', '2500000');
  expect(await fetchMetadataDocument(url)).toEqual({
    kind: 'media',
    contentType: 'image/jpeg',
  });
  expect(text).not.toHaveBeenCalled();
});
it('rejects a body over the size cap', async () => {
  response('é'.repeat(30000));
  await expect(fetchMetadataDocument(url)).rejects.toThrow();
  const text = response('', 'application/json', '50001');
  await expect(fetchMetadataDocument(url)).rejects.toThrow();
  expect(text).not.toHaveBeenCalled();
});
it('parses a JSON object', async () => {
  response('{"name":"Art"}');
  expect(await fetchMetadataDocument(url)).toEqual({
    kind: 'json',
    value: { name: 'Art' },
  });
  expect(request).toHaveBeenCalledWith(url, {
    credentials: 'omit',
    signal: expect.anything(),
  });
});
it('refuses a non-https URL', async () => {
  await expect(fetchMetadataDocument('http://example.org')).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
