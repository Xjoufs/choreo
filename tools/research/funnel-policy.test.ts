import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeCase, authorizePath } from './funnel-policy.ts';

const policy = {
  mandatoryOriginalVideo: 'C:/data/1341_raw.MP4',
  cases: [{ id: 'case1', partition: 'development' }, { id: 'case3', partition: 'development' },
    { id: 'case6', partition: 'development' }, { id: 'case2', partition: 'sealed' }],
};
test('normal: development and mandatory original are admitted', () => {
  assert.equal(authorizeCase(policy, 'case1'), 'development');
  assert.equal(authorizeCase(policy, '1341_raw'), 'development');
});
test('missing case: fail closed before any payload read', () => {
  assert.throws(() => authorizeCase(policy, 'case9'), /not in policy/);
});
test('overlapping names do not bypass sealed partition', () => {
  assert.throws(() => authorizePath(policy, 'case1', 'C:/output/case2/input.json'), /sealed/);
  assert.throws(() => authorizeCase(policy, 'case2', { sealed: true, frozenSha256: 'a'.repeat(64) }), /step 0/);
});
test('bystander or unrelated case data cannot be relabeled development', () => {
  assert.throws(() => authorizePath(policy, 'case1', 'C:/output/case3/input.json'), /different case/);
  assert.throws(() => authorizePath(policy, 'case1', 'C:/output/groundtruth/labels.json'), /ground truth/);
});
