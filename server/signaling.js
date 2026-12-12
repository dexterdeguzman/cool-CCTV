import { WebSocketServer } from 'ws';
import { iceConfig } from './config.js';

const SWEEP_MS = 10_000;
const HEARTBEAT_MS = 30_000;
const MAX_MESSAGE_BYTES = 64 * 1024;

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

export function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  // Render's proxy appends the real client address; earlier entries are client-controlled.
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',').pop().trim();
  return req.socket.remoteAddress;
}

/** Attaches the /ws signaling endpoint to an http server. Returns a stop() function. */
export function attachSignaling(httpServer, registry) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  httpServer.on('upgrade', (req, socket, head) => {
    if (String(req.url).split('?')[0] !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws, req) => {
    const ip = clientIp(req);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw) => {
      ws.isAlive = true;
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { msg = null; }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        send(ws, { type: 'error', error: 'bad-request' });
        return;
      }
      handle(ws, msg, ip);
    });

    ws.on('close', () => detach(ws));
    ws.on('error', () => {});
  });

  /** Removes a socket from its room and tells the other side. */
  function detach(ws) {
    const left = registry.leave(ws);
    if (!left) return;
    if (left.other) {
      send(left.other, { type: 'peer-left' });
      // When the camera goes, the watcher is released too; it rejoins once the camera is back.
      if (left.role === 'camera') registry.leave(left.other);
    }
  }

  function handle(ws, msg, ip) {
    switch (msg.type) {
      case 'ping':
        send(ws, { type: 'pong' });
        return;
      case 'create': {
        detach(ws);
        const { code, password } = registry.createRoom(ws);
        send(ws, { type: 'created', code, password, ...iceConfig() });
        return;
      }
      case 'resume': {
        detach(ws);
        const previous = registry.rooms.get(msg.code)?.camera ?? null;
        const res = registry.resumeRoom(msg.code, msg.password, ws);
        if (!res.ok) { send(ws, { type: 'error', error: res.error }); return; }
        send(ws, { type: 'created', code: msg.code, password: msg.password, ...iceConfig() });
        if (previous && previous !== ws) send(previous, { type: 'error', error: 'replaced' });
        if (res.released) send(res.released, { type: 'peer-left' });
        return;
      }
      case 'join': {
        if (registry.handles.get(ws)?.code !== msg.code) detach(ws);
        const res = registry.joinRoom(msg.code, msg.password, ws, ip);
        if (!res.ok) { send(ws, { type: 'error', error: res.error }); return; }
        send(ws, { type: 'joined', ...iceConfig() });
        send(registry.peerOf(ws), { type: 'watcher-joined' });
        return;
      }
      case 'signal': {
        const peer = registry.peerOf(ws);
        if (peer && msg.data && typeof msg.data === 'object') send(peer, { type: 'signal', data: msg.data });
        return;
      }
      case 'stop': {
        if (!isCamera(ws)) return;
        const code = registry.handles.get(ws).code;
        const watcher = registry.endRoom(code);
        send(watcher, { type: 'peer-left' });
        return;
      }
      default:
        send(ws, { type: 'error', error: 'bad-request' });
    }
  }

  function isCamera(ws) {
    return registry.handles.get(ws)?.role === 'camera';
  }

  const sweepTimer = setInterval(() => registry.sweep(), SWEEP_MS);
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  sweepTimer.unref();
  heartbeatTimer.unref();

  return function stop() {
    clearInterval(sweepTimer);
    clearInterval(heartbeatTimer);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  };
}
