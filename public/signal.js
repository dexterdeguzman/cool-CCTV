// WebSocket signaling client with auto-reconnect and heartbeat.
// Dispatches 'open', 'close', and one CustomEvent per server message type (detail = message).

const BACKOFF_MS = [1000, 2000, 5000, 10000];
const PING_MS = 25000;

export class SignalClient extends EventTarget {
  #ws = null;
  #attempt = 0;
  #closed = false;
  #pingTimer = null;
  #retryTimer = null;

  connect() {
    this.#closed = false;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.#ws = ws;

    ws.onopen = () => {
      this.#attempt = 0;
      clearInterval(this.#pingTimer);
      this.#pingTimer = setInterval(() => this.send({ type: 'ping' }), PING_MS);
      this.dispatchEvent(new Event('open'));
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg && typeof msg.type === 'string') {
        this.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
      }
    };
    ws.onclose = () => {
      clearInterval(this.#pingTimer);
      if (this.#ws !== ws) return;
      this.dispatchEvent(new Event('close'));
      if (this.#closed) return;
      const delay = BACKOFF_MS[Math.min(this.#attempt++, BACKOFF_MS.length - 1)];
      this.#retryTimer = setTimeout(() => this.connect(), delay);
    };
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
    this.#ws?.close();
  }
}
