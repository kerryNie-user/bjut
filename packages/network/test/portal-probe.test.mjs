import assert from 'node:assert/strict';
import {test} from 'node:test';
import {probeCampusPortal} from '../src/portal-probe.mjs';
import {probeNetwork} from '../src/discovery.mjs';

test('recognizes the actual portal without needing an SSID', async () => {
  const result = await probeCampusPortal({statusImpl: async () => ({transport:'physical_wifi', response:{result:1}})});
  assert.equal(result.environment,'campus');
  assert.equal(result.state,'online');
});
test('a captive physical session overrides online connectivity through TUN', async () => {
  const result = await probeNetwork({fetchImpl:async()=>new Response(null,{status:204}),probes:['http://probe.test'],probeCampusImpl:()=>probeCampusPortal({statusImpl:async()=>({transport:'physical_wifi',response:{result:0}})})});
  assert.equal(result.state,'captive');
  assert.equal(result.environment,'campus');
});
test('rejects generic JSONP or a system-proxy response as portal evidence', async () => {
  for(const result of [{transport:'system',response:{result:1}}, {transport:'physical_wifi',response:{result:'ok'}}, {transport:'physical_wifi',response:{}}]) {
    assert.equal(await probeCampusPortal({statusImpl:async()=>result}),null);
  }
});
test('keeps a detected second portal separate from wlgn', async () => {
  const result=await probeNetwork({probes:['http://probe.test'],fetchImpl:async()=>new Response(null,{status:302,headers:{location:'http://10.0.0.1/a79.htm'}}),probeCampusImpl:async()=>({state:'online',environment:'campus'})});
  assert.equal(result.environment,'dorm');
});
