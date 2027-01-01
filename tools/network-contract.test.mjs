import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseLanding } from '../packages/network/src/dorm.mjs';
import { parseJsonp } from '../packages/network/src/protocol.mjs';
import { resolveNetwork } from '../packages/network/src/wifi.mjs';

const samples = JSON.parse(readFileSync(
  new URL('../crates/bjut-sdk/tests/fixtures/network.json', import.meta.url), 'utf8',
));

test('network SDK compatibility for SSID hints, JSONP and stored dorm context', () => {
  for (const [ssid, expected] of samples.ssid)
    assert.equal(resolveNetwork({}, ssid).environment, expected);
  for (const [text, expected] of samples.jsonp) {
    if (expected === null) assert.throws(() => parseJsonp(text));
    else assert.deepEqual(parseJsonp(text), expected);
  }
  const { html, url, expected } = samples.landing;
  const ctx = parseLanding(html, url);
  for (const [key, value] of Object.entries(expected)) assert.equal(ctx[key], value);
  assert.ok(!JSON.stringify(ctx).includes('excluded'));
});
