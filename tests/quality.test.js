import test from 'node:test';
import assert from 'node:assert/strict';
import { qualityOptionsForSource, capQuality } from '../lib/terabox.js';

test('720p source never offers fake 1080p', () => {
  assert.deepEqual(qualityOptionsForSource(1280, 720), [360, 480, 720]);
  assert.equal(capQuality(1080, 1280, 720), 720);
  assert.equal(capQuality(2160, 1280, 720), 720);
});
test('portrait source capped by short side', () => {
  assert.deepEqual(qualityOptionsForSource(720, 1280), [360, 480, 720]);
  assert.deepEqual(qualityOptionsForSource(500, 848), [360, 480]);
});
test('1080p source offers 1080p, unknown caps at 480', () => {
  assert.deepEqual(qualityOptionsForSource(1920, 1080), [360, 480, 720, 1080]);
  assert.equal(capQuality(720, 1920, 1080), 720);
  assert.deepEqual(qualityOptionsForSource(null, null), [360, 480]);
  assert.equal(capQuality(1080, null, null), 480);
});
