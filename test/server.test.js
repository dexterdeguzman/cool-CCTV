import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import net from 'node:net';
import { startServer } from '../server/index.js';
import { iceConfig } from '../server/config.js';
import { clientIp } from '../server/signaling.js';
import { RoomRegistry } from '../server/rooms.js';

let app;
before(async () => { app = await startServer({ port: 0 }); });
after(async () => { await app.close(); });

const sockets = [];
after(() => sockets.forEach((ws) => ws.terminate()));

/** Opens a ws client that queues every incoming JSON message. */
function client(url = app.url) {
  const ws = new WebSocket(url.replace(/^http/, 'ws') + '/ws');
  sockets.push(ws);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const w = waiters.shift();
    if (w) w(msg); else queue.push(msg);
  });
  const ready = new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  return {
    ws,
    async send(msg) { await ready; ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); },
    next(timeoutMs = 2000) {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('timed out waiting for message')), timeoutMs);
        waiters.push((m) => { clearTimeout(t); res(m); });
      });
    },
    close() { ws.close(); },
  };
}

/** Next message without the iceServers field. */
async function nextOf(c) {
  const { iceServers, ...rest } = await c.next();
  return rest;
}

async function newRoom(url) {
  const cam = client(url);
  await cam.send({ type: 'create' });
  const created = await cam.next();
  assert.equal(created.type, 'created');
  return { cam, code: created.code, password: created.password };
}

async function joinAs(code, password, url) {
  const w = client(url);
  await w.send({ type: 'join', code, password });
  return { w, reply: await w.next() };
}

test('GET /healthz returns ok', async () => {
  const res = await fetch(app.url + '/healthz');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
});

test('GET / and /w/:code serve html', async () => {
  for (const path of ['/', '/w/ABC234', '/w/%E0', '/w/OOOOOO']) {
    const res = await fetch(app.url + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), /text\/html/);
  }
});

test('ICE config is not served over plain HTTP (TURN credentials stay private)', async () => {
  const res = await fetch(app.url + '/config');
  assert.equal(res.status, 404);
});

test('created and joined messages carry the ICE servers', async () => {
  const cam = client();
  await cam.send({ type: 'create' });
  const created = await cam.next();
  assert.equal(created.iceServers[0].urls, 'stun:stun.l.google.com:19302');
  const w = client();
  await w.send({ type: 'join', code: created.code, password: created.password });
  const joined = await w.next();
  assert.equal(joined.type, 'joined');
  assert.equal(joined.iceServers[0].urls, 'stun:stun.l.google.com:19302');
});

test('malformed websocket upgrade URL does not crash the server', async () => {
  let crash = null;
  const onCrash = (err) => { crash = err; };
  process.on('uncaughtException', onCrash);
  const port = new URL(app.url).port;
  await new Promise((resolve) => {
    const sock = net.connect(port, 'localhost', () => {
      sock.write('GET //[ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
        'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    });
    sock.on('close', resolve);
    sock.on('error', resolve);
    setTimeout(() => { sock.destroy(); resolve(); }, 500);
  });
  process.off('uncaughtException', onCrash);
  assert.equal(crash, null, `server threw: ${crash?.message}`);
  const res = await fetch(app.url + '/healthz');
  assert.equal(res.status, 200);
});

test('clientIp uses the proxy-appended (rightmost) forwarded address', () => {
  const req = { headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, socket: { remoteAddress: '10.0.0.1' } };
  assert.equal(clientIp(req), '203.0.113.9');
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '10.0.0.1' } }), '10.0.0.1');
});

test('a camera taking over its room releases the watcher and tells the old camera', async () => {
  const { cam, code, password } = await newRoom();
  const { w } = await joinAs(code, password);
  await cam.next();
  const cam2 = client();
  await cam2.send({ type: 'resume', code, password });
  assert.equal((await cam2.next()).type, 'created');
  assert.deepEqual(await w.next(), { type: 'peer-left' });
  assert.deepEqual(await cam.next(), { type: 'error', error: 'replaced' });
  await w.send({ type: 'join', code, password });
  assert.equal((await w.next()).type, 'joined');
  assert.deepEqual(await cam2.next(), { type: 'watcher-joined' });
});

test('path traversal and unknown files are 404', async () => {
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/nope.js']) {
    const res = await fetch(app.url + path);
    assert.equal(res.status, 404, path);
  }
});

test('iceConfig adds TURN only when all three env vars are set', () => {
  const full = iceConfig({ TURN_URL: 'turn:x', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p' });
  assert.deepEqual(full.iceServers[1], { urls: 'turn:x', username: 'u', credential: 'p' });
  assert.equal(iceConfig({ TURN_URL: 'turn:x', TURN_USERNAME: 'u' }).iceServers.length, 1);
  assert.equal(iceConfig({}).iceServers.length, 1);
});

test('camera and watcher connect and relay signals both ways', async () => {
  const { cam, code, password } = await newRoom();
  const { w, reply } = await joinAs(code, password);
  assert.equal(reply.type, 'joined');
  assert.deepEqual(await cam.next(), { type: 'watcher-joined' });

  const offer = { description: { type: 'offer', sdp: 'x' } };
  await cam.send({ type: 'signal', data: offer });
  assert.deepEqual(await w.next(), { type: 'signal', data: offer });

  const cand = { candidate: { candidate: 'c', sdpMid: '0' } };
  await w.send({ type: 'signal', data: cand });
  assert.deepEqual(await cam.next(), { type: 'signal', data: cand });
});

test('second watcher is busy; slot frees when first watcher closes', async () => {
  const { cam, code, password } = await newRoom();
  const first = await joinAs(code, password);
  await cam.next(); // watcher-joined
  const second = await joinAs(code, password);
  assert.deepEqual(second.reply, { type: 'error', error: 'room-busy' });
  first.w.close();
  assert.deepEqual(await cam.next(), { type: 'peer-left' });
  const third = await joinAs(code, password);
  assert.equal(third.reply.type, 'joined');
});

test('wrong password gets bad-password', async () => {
  const { code } = await newRoom();
  const { reply } = await joinAs(code, 'A'.repeat(22));
  assert.deepEqual(reply, { type: 'error', error: 'bad-password' });
});

test('camera drop then resume keeps the room usable', async () => {
  const { cam, code, password } = await newRoom();
  const { w } = await joinAs(code, password);
  await cam.next();
  cam.close();
  assert.deepEqual(await w.next(), { type: 'peer-left' });

  const late = await joinAs(code, password);
  assert.deepEqual(late.reply, { type: 'error', error: 'no-camera' });

  const cam2 = client();
  await cam2.send({ type: 'resume', code, password });
  assert.deepEqual(await nextOf(cam2), { type: 'created', code, password });
  // the original watcher was detached on peer-left, so it rejoins like anyone else
  await w.send({ type: 'join', code, password });
  assert.equal((await w.next()).type, 'joined');
  assert.deepEqual(await cam2.next(), { type: 'watcher-joined' });
});

test('resume on a fresh server recreates the room (restart case)', async () => {
  const other = await startServer({ port: 0, registry: new RoomRegistry() });
  try {
    const cam = client(other.url);
    await cam.send({ type: 'resume', code: 'ABC234', password: 'B'.repeat(22) });
    assert.deepEqual(await nextOf(cam), { type: 'created', code: 'ABC234', password: 'B'.repeat(22) });
    const { reply } = await joinAs('ABC234', 'B'.repeat(22), other.url);
    assert.equal(reply.type, 'joined');
  } finally {
    await other.close();
  }
});

test('garbage and unknown messages get bad-request and socket stays open', async () => {
  const c = client();
  await c.send('not json');
  assert.deepEqual(await c.next(), { type: 'error', error: 'bad-request' });
  await c.send({ type: 'nope' });
  assert.deepEqual(await c.next(), { type: 'error', error: 'bad-request' });
  await c.send('null');
  assert.deepEqual(await c.next(), { type: 'error', error: 'bad-request' });
  await c.send({ type: 'ping' });
  assert.deepEqual(await c.next(), { type: 'pong' });
});

test('signal from a socket without a peer is ignored', async () => {
  const c = client();
  await c.send({ type: 'signal', data: { candidate: {} } });
  await c.send({ type: 'ping' });
  assert.deepEqual(await c.next(), { type: 'pong' });
});

test('camera stop ends the room', async () => {
  const { cam, code, password } = await newRoom();
  const { w } = await joinAs(code, password);
  await cam.next();
  await cam.send({ type: 'stop' });
  assert.deepEqual(await w.next(), { type: 'peer-left' });
  const { reply } = await joinAs(code, password);
  assert.deepEqual(reply, { type: 'error', error: 'no-camera' });
});

test('a watcher cannot stop a room', async () => {
  const { cam, code, password } = await newRoom();
  const { w } = await joinAs(code, password);
  await cam.next();
  await w.send({ type: 'stop' });
  await w.send({ type: 'ping' });
  assert.deepEqual(await w.next(), { type: 'pong' });
  const busy = await joinAs(code, password);
  assert.deepEqual(busy.reply, { type: 'error', error: 'room-busy' });
});
