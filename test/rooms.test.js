import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_ALPHABET,
  generateCode,
  generatePassword,
  RoomRegistry,
} from '../server/rooms.js';

function setup(opts = {}) {
  const clock = { t: 1_000_000 };
  const reg = new RoomRegistry({ now: () => clock.t, ...opts });
  return { reg, clock };
}

const IP = '1.1.1.1';

test('generateCode returns 6 chars from the alphabet', () => {
  for (let i = 0; i < 50; i++) {
    const code = generateCode();
    assert.equal(code.length, 6);
    for (const ch of code) assert.ok(CODE_ALPHABET.includes(ch), ch);
  }
});

test('generatePassword is 128-bit base64url', () => {
  assert.match(generatePassword(), /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(generatePassword(), generatePassword());
});

test('watcher joins with the right password and peers are linked', () => {
  const { reg } = setup();
  const cam = {}, w = {};
  const { code, password } = reg.createRoom(cam);
  assert.deepEqual(reg.joinRoom(code, password, w, IP), { ok: true });
  assert.equal(reg.peerOf(cam), w);
  assert.equal(reg.peerOf(w), cam);
});

test('wrong password is rejected', () => {
  const { reg } = setup();
  const { code } = reg.createRoom({});
  assert.deepEqual(reg.joinRoom(code, 'nope', {}, IP), { ok: false, error: 'bad-password' });
});

test('unknown room reports no-camera, not bad-password', () => {
  const { reg } = setup();
  assert.deepEqual(reg.joinRoom('ABCDEF', 'whatever', {}, IP), { ok: false, error: 'no-camera' });
});

test('second watcher is turned away until the first leaves', () => {
  const { reg } = setup();
  const cam = {}, w1 = {}, w2 = {}, w3 = {};
  const { code, password } = reg.createRoom(cam);
  reg.joinRoom(code, password, w1, IP);
  assert.deepEqual(reg.joinRoom(code, password, w2, IP), { ok: false, error: 'room-busy' });
  assert.deepEqual(reg.leave(w1), { code, role: 'watcher', other: cam });
  assert.equal(reg.peerOf(cam), null);
  assert.deepEqual(reg.joinRoom(code, password, w3, IP), { ok: true });
});

test('10 wrong passwords lock that IP for 15 minutes only', () => {
  const { reg, clock } = setup();
  const { code, password } = reg.createRoom({});
  for (let i = 0; i < 10; i++) {
    assert.equal(reg.joinRoom(code, 'bad', {}, IP).error, 'bad-password');
  }
  assert.deepEqual(reg.joinRoom(code, password, {}, IP), { ok: false, error: 'locked' });
  const w2 = {};
  assert.deepEqual(reg.joinRoom(code, password, w2, '2.2.2.2'), { ok: true });
  reg.leave(w2);
  clock.t += 15 * 60_000;
  assert.deepEqual(reg.joinRoom(code, password, {}, IP), { ok: true });
});

test('camera leaving keeps the room for the grace period and resume works', () => {
  const { reg, clock } = setup();
  const cam = {}, cam2 = {};
  const { code, password } = reg.createRoom(cam);
  assert.deepEqual(reg.leave(cam), { code, role: 'camera', other: null });
  assert.equal(reg.joinRoom(code, password, {}, IP).error, 'no-camera');
  clock.t += 30_000;
  reg.sweep();
  assert.deepEqual(reg.resumeRoom(code, password, cam2), { ok: true });
  assert.deepEqual(reg.joinRoom(code, password, {}, IP), { ok: true });
});

test('sweep deletes rooms whose camera has been gone 60s', () => {
  const { reg, clock } = setup();
  const cam = {};
  const { code, password } = reg.createRoom(cam);
  reg.leave(cam);
  clock.t += 60_000;
  reg.sweep();
  // deleted: a different password can now claim the code via resume
  assert.deepEqual(reg.resumeRoom(code, generatePassword(), {}), { ok: true });
  assert.equal(reg.joinRoom(code, password, {}, '9.9.9.9').error, 'bad-password');
});

test('sweep keeps rooms whose camera is present or recently gone', () => {
  const { reg, clock } = setup();
  const cam = {}, cam2 = {};
  const a = reg.createRoom(cam);
  const b = reg.createRoom(cam2);
  reg.leave(cam2);
  clock.t += 59_000;
  reg.sweep();
  assert.equal(reg.resumeRoom(a.code, 'x'.repeat(22), {}).error, 'bad-password');
  assert.equal(reg.resumeRoom(b.code, 'x'.repeat(22), {}).error, 'bad-password');
});

test('resume on unknown code recreates the room (server restart)', () => {
  const { reg } = setup();
  const password = generatePassword();
  assert.deepEqual(reg.resumeRoom('ABC234', password, {}), { ok: true });
  assert.deepEqual(reg.joinRoom('ABC234', password, {}, IP), { ok: true });
});

test('resume with wrong password on existing room is rejected', () => {
  const { reg } = setup();
  const { code } = reg.createRoom({});
  assert.deepEqual(reg.resumeRoom(code, generatePassword(), {}), { ok: false, error: 'bad-password' });
});

test('resume with malformed code or password is bad-request', () => {
  const { reg } = setup();
  assert.deepEqual(reg.resumeRoom('abc', generatePassword(), {}), { ok: false, error: 'bad-request' });
  assert.deepEqual(reg.resumeRoom('ABC234', 'short', {}), { ok: false, error: 'bad-request' });
  assert.deepEqual(reg.resumeRoom('ABC234', undefined, {}), { ok: false, error: 'bad-request' });
});

test('resume replaces a still-attached stale camera handle', () => {
  const { reg } = setup();
  const cam = {}, cam2 = {}, w = {};
  const { code, password } = reg.createRoom(cam);
  reg.joinRoom(code, password, w, IP);
  assert.deepEqual(reg.resumeRoom(code, password, cam2), { ok: true, released: w });
  assert.equal(reg.leave(cam), null);
});

test('endRoom deletes the room and returns the watcher', () => {
  const { reg } = setup();
  const cam = {}, w = {};
  const { code, password } = reg.createRoom(cam);
  reg.joinRoom(code, password, w, IP);
  assert.equal(reg.endRoom(code), w);
  assert.equal(reg.joinRoom(code, password, {}, IP).error, 'no-camera');
  assert.equal(reg.peerOf(w), null);
  assert.equal(reg.endRoom('NOPE22'), null);
});

test('join with non-string inputs does not throw', () => {
  const { reg } = setup();
  const { code } = reg.createRoom({});
  assert.equal(reg.joinRoom(code, undefined, {}, IP).error, 'bad-password');
  assert.equal(reg.joinRoom(undefined, undefined, {}, IP).error, 'no-camera');
});

test('failed attempts for a room are forgotten when the room is deleted', () => {
  const { reg } = setup();
  const { code } = reg.createRoom({});
  for (let i = 0; i < 5; i++) reg.joinRoom(code, 'bad', {}, `10.0.0.${i}`);
  reg.endRoom(code);
  assert.equal(reg.attempts.size, 0);
});

test('sweep forgets stale sub-threshold attempts after the lockout window', () => {
  const { reg, clock } = setup();
  const { code } = reg.createRoom({});
  reg.joinRoom(code, 'bad', {}, IP);
  clock.t += 15 * 60_000;
  reg.sweep();
  assert.equal(reg.attempts.size, 0);
});

test('resume over a live camera handle releases the watcher', () => {
  const { reg } = setup();
  const cam = {}, cam2 = {}, w = {};
  const { code, password } = reg.createRoom(cam);
  reg.joinRoom(code, password, w, IP);
  const res = reg.resumeRoom(code, password, cam2);
  assert.deepEqual(res, { ok: true, released: w });
  assert.equal(reg.peerOf(cam2), null);
  assert.equal(reg.peerOf(w), null);
});
