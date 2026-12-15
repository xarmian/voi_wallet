import { exportRecord } from '../exportRecord';
import algosdk from 'algosdk';
import { created, list } from './fixtures';
it('exports public multisig parameters that derive the group address', async () => {
  const create = await created();
  const { record, fileName } = exportRecord(create);
  expect(fileName).toBe('Trip fund-group.json');
  const { version, threshold, signers } = record.multisig;
  expect(
    algosdk.multisigAddress({ version, threshold, addrs: signers }).toString()
  ).toBe(create.note.receiver);
  expect(record.members).toEqual(
    list.members.map(({ account, signer }) => ({ account, signer }))
  );
  expect(record).toMatchObject({
    format: 'voi-group-record',
    version: 1,
    createdRound: 20,
    createTxId: create.note.txId,
  });
  expect(JSON.stringify(record)).not.toMatch(/chatKey|groupKey|secret/);
});
