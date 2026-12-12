import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const PASSWORD_RE = /^[A-Za-z0-9_-]{22}$/;

export function generateCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

export function generatePassword() {
  return randomBytes(16).toString('base64url');
}

function hash(password) {
  return createHash('sha256').update(String(password)).digest();
}

/**
 * In-memory rooms. Handles (camera/watcher) are opaque objects — usually sockets.
 * One camera and at most one watcher per room.
 */
export class RoomRegistry {
  constructor({ now = Date.now, graceMs = 60_000, maxBadAttempts = 10, lockoutMs = 900_000 } = {}) {
    this.now = now;
    this.graceMs = graceMs;
    this.maxBadAttempts = maxBadAttempts;
    this.lockoutMs = lockoutMs;
    this.rooms = new Map(); // code -> { code, passwordHash, camera, watcher, cameraGoneAt }
    this.handles = new Map(); // handle -> { code, role }
    this.attempts = new Map(); // `${code}|${ip}` -> { count, until }
  }

  createRoom(camera) {
    let code;
    do code = generateCode();
    while (this.rooms.has(code));
    const password = generatePassword();
    this.#addRoom(code, password, camera);
    return { code, password };
  }

  resumeRoom(code, password, camera) {
    if (typeof code !== 'string' || !CODE_RE.test(code)) return { ok: false, error: 'bad-request' };
    if (typeof password !== 'string' || !PASSWORD_RE.test(password)) return { ok: false, error: 'bad-request' };
    const room = this.rooms.get(code);
    if (!room) {
      this.#addRoom(code, password, camera);
      return { ok: true };
    }
    if (!timingSafeEqual(room.passwordHash, hash(password))) return { ok: false, error: 'bad-password' };
    let released = null;
    if (room.camera && room.camera !== camera) {
      // Another socket still holds this room (stale connection or second tab): take over,
      // and release the watcher so it rebuilds its connection with the new camera.
      this.handles.delete(room.camera);
      if (room.watcher) {
        released = room.watcher;
        this.handles.delete(room.watcher);
        room.watcher = null;
      }
    }
    room.camera = camera;
    room.cameraGoneAt = null;
    this.handles.set(camera, { code, role: 'camera' });
    return released ? { ok: true, released } : { ok: true };
  }

  joinRoom(code, password, watcher, ip) {
    const key = `${code}|${ip}`;
    const attempt = this.attempts.get(key);
    if (attempt?.until && attempt.until > this.now()) return { ok: false, error: 'locked' };
    if (attempt?.until) this.attempts.delete(key);

    const room = typeof code === 'string' ? this.rooms.get(code) : undefined;
    if (!room || !room.camera) return { ok: false, error: 'no-camera' };

    if (!timingSafeEqual(room.passwordHash, hash(password))) {
      const a = this.attempts.get(key) ?? { count: 0, until: 0, lastAt: 0 };
      a.count += 1;
      a.lastAt = this.now();
      if (a.count >= this.maxBadAttempts) a.until = this.now() + this.lockoutMs;
      this.attempts.set(key, a);
      return { ok: false, error: 'bad-password' };
    }
    this.attempts.delete(key);

    if (room.watcher && room.watcher !== watcher) return { ok: false, error: 'room-busy' };
    room.watcher = watcher;
    this.handles.set(watcher, { code, role: 'watcher' });
    return { ok: true };
  }

  leave(handle) {
    const entry = this.handles.get(handle);
    if (!entry) return null;
    this.handles.delete(handle);
    const room = this.rooms.get(entry.code);
    if (!room) return null;
    if (entry.role === 'camera') {
      room.camera = null;
      room.cameraGoneAt = this.now();
      return { code: room.code, role: 'camera', other: room.watcher };
    }
    room.watcher = null;
    return { code: room.code, role: 'watcher', other: room.camera };
  }

  endRoom(code) {
    const room = this.rooms.get(code);
    if (!room) return null;
    this.#deleteRoom(room);
    return room.watcher;
  }

  sweep() {
    const now = this.now();
    for (const room of this.rooms.values()) {
      if (!room.camera && room.cameraGoneAt !== null && now - room.cameraGoneAt >= this.graceMs) {
        this.#deleteRoom(room);
      }
    }
    for (const [key, a] of this.attempts) {
      if (a.until ? a.until <= now : now - a.lastAt >= this.lockoutMs) this.attempts.delete(key);
    }
  }

  peerOf(handle) {
    const entry = this.handles.get(handle);
    if (!entry) return null;
    const room = this.rooms.get(entry.code);
    if (!room) return null;
    return (entry.role === 'camera' ? room.watcher : room.camera) ?? null;
  }

  #addRoom(code, password, camera) {
    this.rooms.set(code, { code, passwordHash: hash(password), camera, watcher: null, cameraGoneAt: null });
    this.handles.set(camera, { code, role: 'camera' });
  }

  #deleteRoom(room) {
    this.rooms.delete(room.code);
    const prefix = `${room.code}|`;
    for (const key of this.attempts.keys()) if (key.startsWith(prefix)) this.attempts.delete(key);
    if (room.camera) this.handles.delete(room.camera);
    if (room.watcher) this.handles.delete(room.watcher);
  }
}
