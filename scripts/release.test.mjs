import assert from 'node:assert/strict';
import test from 'node:test';
import { nextVersion, staleReleases } from './release.mjs';

const at = (n) => new Date(Date.UTC(2027, 0, n)).toISOString();
const dev = (n) => ({ tag_name: `v0.1.1+0000000${n}`, prerelease: true, draft: false, published_at: at(n) });
const stable = (v, n) => ({ tag_name: `v${v}`, prerelease: false, draft: false, published_at: at(n) });
const tags = (list) => list.map((r) => r.tag_name);

test('下一版本只由已发布的正式版推进', () => {
  assert.equal(nextVersion([]), '0.1.1');
  assert.equal(nextVersion([dev(1)]), '0.1.1');
  assert.equal(nextVersion([stable('0.1.9', 1), stable('0.1.10', 2)]), '0.1.11');
  assert.equal(nextVersion([{ ...stable('0.2.0', 1), draft: true }]), '0.1.1');
});

test('没有正式版时保留最新 5 个开发版', () => {
  assert.deepEqual(tags(staleReleases([1, 2, 3, 4, 5, 6, 7].map(dev))), [dev(2), dev(1)].map((r) => r.tag_name));
});

test('有正式版时保留 1 个回退版和之后最新 4 个，不删正式版', () => {
  const list = [dev(1), dev(2), stable('0.1.1', 3), dev(4), dev(5), dev(6), dev(7), dev(8)];
  assert.deepEqual(tags(staleReleases(list)), [dev(4), dev(1)].map((r) => r.tag_name));
});
