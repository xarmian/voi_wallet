import { proposalStatusTone } from '../proposalStatusTone';

it.each([
  ['posting', 'busy'],
  ['sending', 'busy'],
  ['checking', 'busy'],
  ['waiting', 'waiting'],
  ['scheduled', 'success'],
  ['sent', 'success'],
  ['changed', 'success'],
  ['declined', 'error'],
  ['notSent', 'error'],
  ['failed', 'error'],
  ['expired', 'muted'],
  ['withdrawn', 'muted'],
  ['membersChanged', 'muted'],
  ['unknown', 'waiting'],
])('gives %s the %s treatment', (status, expected) => {
  expect(proposalStatusTone(status)).toBe(expected);
});
