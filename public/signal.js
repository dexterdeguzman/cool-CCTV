// WebSocket signaling client with auto-reconnect and heartbeat.
// Dispatches 'open', 'close', and one CustomEvent per server message type (detail = message).

const BACKOFF_MS = [1000, 2000, 5000, 10000];

export class SignalClient extends EventTarget {
  #ws = null;
  #attempt = 0;
  #closed = false;
  #pingTimer = null;
  #retryTimer = null;
  #pongTimer = null;
  #pingMs;
  #pongTimeoutMs;

  constructor({ pingMs = 25000, pongTimeoutMs = 10000 } = {}) {
    super();
    this.#pingMs = pingMs;
    this.#pongTimeoutMs = pongTimeoutMs;
  }

  connect() {
    this.#closed = false;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.#ws = ws;

    ws.onopen = () => {
      this.#attempt = 0;
      clearInterval(this.#pingTimer);
      this.#pingTimer = setInterval(() => this.#ping(ws), this.#pingMs);
      this.dispatchEvent(new Event('open'));
    };
    ws.onmessage = (e) => {
      clearTimeout(this.#pongTimer);
      this.#pongTimer = null;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg && typeof msg.type === 'string') {
        this.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
      }
    };
    ws.onclose = () => this.#onClosed(ws);
  }

  #ping(ws) {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'ping' }));
    if (this.#pongTimer) return; // still waiting on an earlier ping
    // A dead link (Wi-Fi drop, NAT rebinding) may never fire 'close'; give up on it ourselves.
    this.#pongTimer = setTimeout(() => {
      this.#pongTimer = null;
      ws.onclose = null;
      ws.onmessage = null;
      try { ws.close(); } catch {}
      this.#onClosed(ws);
    }, this.#pongTimeoutMs);
  }

  #onClosed(ws) {
    if (this.#ws !== ws) return;
    clearInterval(this.#pingTimer);
    clearTimeout(this.#pongTimer);
    this.#pongTimer = null;
    this.#ws = null;
    this.dispatchEvent(new Event('close'));
    if (this.#closed) return;
    const delay = BACKOFF_MS[Math.min(this.#attempt++, BACKOFF_MS.length - 1)];
    this.#retryTimer = setTimeout(() => this.connect(), delay);
  }

  get connected() {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

  send(msg) {
    if (this.connected) this.#ws.send(JSON.stringify(msg));
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#retryTimer);
    clearInterval(this.#pingTimer);
    clearTimeout(this.#pongTimer);
    this.#ws?.close();
  }
}
