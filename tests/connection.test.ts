import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectionChannels,
  createConnectionStore,
  readConfiguration,
} from '../src/core/connection';

const body = (enabled = true) => ({
  enabled,
  channels: Object.fromEntries(
    connectionChannels.map((c) => [c, { configured: c === 'desktop' || c === 'lidar' }]),
  ),
});

test('configured channels are idle, never represented as online from configuration alone', () => {
  const store = createConnectionStore();
  assert.equal(store.getSnapshot().channels.desktop.state, 'unknown');
  store.configure(readConfiguration(body()));
  const s = store.getSnapshot();
  assert.equal(s.channels.desktop.state, 'idle');
  assert.equal(s.channels.lidar.state, 'idle');
  assert.equal(s.channels.telemetry.state, 'unconfigured');
  assert.ok(Object.values(s.channels).every((c) => c.state !== 'live'));
});

test('configuration refresh preserves observed failure and does not reconnect or reset status', () => {
  const store = createConnectionStore();
  const config = readConfiguration(body());
  store.configure(config);
  store.update('desktop', 'error', 'Connection closed');
  const original = store.getSnapshot();
  store.configure(config);
  assert.equal(store.getSnapshot(), original);
  assert.equal(store.getSnapshot().channels.desktop.state, 'error');
});

test('runtime updates affect one channel and configured true does not erase stale data state', () => {
  const store = createConnectionStore();
  const config = readConfiguration(body());
  store.configure(config);
  const lidar = store.getSnapshot().channels.lidar;
  store.update('desktop', 'live', 'frame received');
  store.update('desktop', 'stale', 'no new frame');
  store.configure(config);
  assert.equal(store.getSnapshot().channels.desktop.state, 'stale');
  assert.equal(store.getSnapshot().channels.lidar, lidar);
});

test('local service failure means unknown for idle channels, not a claim that PC2 is offline', () => {
  const store = createConnectionStore();
  store.configure(readConfiguration(body()));
  store.update('desktop', 'live', 'frame received');
  store.unavailable();
  const s = store.getSnapshot();
  assert.equal(s.gateway, 'error');
  assert.equal(s.channels.lidar.state, 'unknown');
  assert.equal(s.channels.lidar.configured, null);
  assert.equal(s.channels.desktop.state, 'live');
});

test('status input requires explicit booleans; disabled gateway cannot mark channels configured', () => {
  assert.throws(() => readConfiguration({ enabled: true, channels: {} }));
  assert.throws(() => readConfiguration({ ...body(), enabled: 'true' }));
  assert.ok(Object.values(readConfiguration(body(false))).every((v) => v === false));
});
