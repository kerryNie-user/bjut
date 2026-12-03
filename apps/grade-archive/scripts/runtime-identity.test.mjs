import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveLaunchNodePath } from './install-launch-agent.mjs';

test('reinstall keeps the executable already authorized by macOS', () => {
  assert.equal(resolveLaunchNodePath('test.plist', { environment:{}, exists:()=>true, readInstalled:()=>'/fixed/signed/node', fallback:()=>'/new/homebrew/node' }), '/fixed/signed/node');
});
test('a runtime migration requires an explicit valid override', () => {
  assert.equal(resolveLaunchNodePath('test.plist', { environment:{BJUT_NODE_PATH:'/new/signed/node'},exists:()=>true,readInstalled:()=>'/old/node' }),'/new/signed/node');
  assert.throws(()=>resolveLaunchNodePath('test.plist',{environment:{BJUT_NODE_PATH:'/missing'},exists:()=>false}));
});
test('first install can select the currently available runtime', () => {
  assert.equal(resolveLaunchNodePath('absent.plist',{environment:{},readInstalled:()=>{throw new Error('missing');},fallback:()=>'/available/node'}),'/available/node');
});
