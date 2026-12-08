import assert from 'node:assert/strict';
import test from 'node:test';
import { filterAndSortPlugins } from '../src/frontend/views/admin/components/pluginList.js';

const rows = [
  { id: 'advanced_history', name: 'Advanced', developer: 'Fable Dog', version: '0.1.0', enabled: true },
  { id: 'notice-c', name: '主题公告 10', description: '维护提醒', developer: 'Cali', version: '0.9.2', enabled: false },
  { id: 'notice-a', name: '主题公告 2', description: '活动提示', developer: 'Probe Team', version: '0.10.1', enabled: true }
];
const select = (options = {}) => filterAndSortPlugins(rows, {
  query: '', status: 'all', sort: 'default', nameOf: p => p.name, descriptionOf: p => p.description,
  ...options
}).map(p => p.id);

test('plugin search matches normalized metadata, description, IDs and version', () => {
  assert.deepEqual(select({query:' ＰＲＯＢＥ '}), ['notice-a']);
  assert.deepEqual(select({query:'提醒'}), ['notice-c']);
  assert.deepEqual(select({query:'notice-c'}), ['notice-c']);
  assert.deepEqual(select({query:'V0.10.1'}), ['notice-a']);
  assert.deepEqual(select({query:'unknown'}), []);
});

test('plugin list combines status and search and sorts names and versions without mutating the store', () => {
  assert.deepEqual(select({query:'主题公告', status:'enabled'}), ['notice-a']);
  assert.deepEqual(select({query:'主题公告', status:'disabled'}), ['notice-c']);
  assert.deepEqual(select({query:'主题公告', sort:'name'}), ['notice-a','notice-c']);
  assert.deepEqual(select({sort:'version'}), ['notice-a','notice-c','advanced_history']);
  assert.deepEqual(select(), ['advanced_history','notice-c','notice-a']);
});
