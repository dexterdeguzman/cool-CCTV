import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer, WebSocket } from 'ws';

// SignalClient is browser code; give it the two globals it needs.
globalThis.WebSocket ??= WebSocket;
const { SignalClient } = await import('../public/signal.js');

const servers = [];
after(() => servers.forEach((s) => s.close()));

function silentServer() {
  // Accepts connections but never answers pings — a half-open link from the client's view.
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ port: 0 }, () => resolve(wss));
    servers.push(wss);
  });
}

test('drops and reconnects when the server stops answering pings', { timeout: 5000 }, async () => {
  const wss = await silentServer();
  globalThis.location = { protocol: 'http:', host: `localhost:${wss.address().port}` };
  let connections = 0;
  wss.on('connection', () => { connections += 1; });

  const client = new SignalClient({ pingMs: 50, pongTimeoutMs: 100 });
  const closed = new Promise((resolve) => client.addEventListener('close', resolve, { once: true }));
  client.connect();
  await closed;
  await new Promise((r) => setTimeout(r, 1300)); // first backoff is 1 s
  client.close();
  assert.ok(connections >= 2, `expected a reconnect, saw ${connections} connection(s)`);
});

test('stays connected while pongs keep arriving', { timeout: 5000 }, async () => {
  const wss = await silentServer();
  wss.on('connection', (ws) => ws.on('message', () => ws.send(JSON.stringify({ type: 'pong' }))));
  globalThis.location = { protocol: 'http:', host: `localhost:${wss.address().port}` };
  let closes = 0;
  const client = new SignalClient({ pingMs: 50, pongTimeoutMs: 100 });
  client.addEventListener('close', () => { closes += 1; });
  client.connect();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(client.connected, true);
  assert.equal(closes, 0);
  client.close();
});
