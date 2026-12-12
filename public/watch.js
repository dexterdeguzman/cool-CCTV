import { SignalClient } from './signal.js';
import { createPeer } from './rtc.js';

const $ = (id) => document.getElementById(id);
const video = $('video');

const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const CONNECT_TIMEOUT_MS = 20000;
const FROZEN_AFTER_MS = 6000;

function parseLink() {
  try {
    const code = decodeURIComponent(location.pathname.split('/')[2] ?? '').toUpperCase();
    const password = new URLSearchParams(location.hash.slice(1)).get('k');
    return { code, password };
  } catch {
    return { code: '', password: null };
  }
}

const { code, password } = parseLink();

let signal = null;
let peer = null;
let retryTimer = null;
let connectTimer = null;
let stopped = false;
let live = false;
let lastTime = -1;
let lastProgressAt = 0;

function show(statusText, kind, message) {
  $('status').textContent = statusText;
  $('status').className = `badge ${kind ?? ''}`;
  $('message').textContent = message ?? '';
  $('message').hidden = !message;
}

function retryJoin(ms) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(join, ms);
}

function join() {
  clearTimeout(retryTimer);
  if (stopped) return;
  signal.send({ type: 'join', code, password });
}

function closePeer() {
  clearTimeout(connectTimer);
  live = false;
  if (peer) { peer.close(); peer = null; }
  video.srcObject = null;
}

function fail(message) {
  stopped = true;
  clearTimeout(retryTimer);
  closePeer();
  signal?.close();
  show('Stopped', 'error', message);
}

function onJoined(e) {
  closePeer();
  const iceServers = Array.isArray(e.detail.iceServers) ? e.detail.iceServers : [];
  show('Connecting…', 'warn', 'Connecting to camera…');
  // Created synchronously so the camera's offer, which may already be on its way, is not missed.
  const pc = createPeer({ iceServers }, signal, {
    onTrack: (ev) => {
      if (pc !== peer) return;
      if (video.srcObject !== ev.streams[0]) video.srcObject = ev.streams[0];
    },
    onState: (state) => {
      if (pc !== peer) return;
      if (state === 'connected') {
        clearTimeout(connectTimer);
        live = true;
        lastProgressAt = Date.now();
        show('Live', 'live', '');
      } else if (state === 'disconnected') {
        live = false;
        show('Reconnecting…', 'warn', '');
      } else if (state === 'failed') {
        giveUpOnPeer("Couldn't connect directly (the network may be blocking it). Retrying…");
      }
    },
  });
  peer = pc;
  connectTimer = setTimeout(() => {
    if (pc === peer && pc.connectionState !== 'connected') {
      giveUpOnPeer('Still connecting… retrying.');
    }
  }, CONNECT_TIMEOUT_MS);
}

function giveUpOnPeer(message) {
  closePeer();
  show('Retrying…', 'warn', message);
  retryJoin(5000);
}

/** Flags a frozen picture (camera paused by its OS, capture lost) instead of claiming Live. */
function framesShown() {
  const q = video.getVideoPlaybackQuality?.();
  if (q) return q.totalVideoFrames;
  return video.webkitDecodedFrameCount ?? video.currentTime;
}

setInterval(() => {
  if (!live) return;
  const t = framesShown();
  if (t !== lastTime) {
    lastTime = t;
    lastProgressAt = Date.now();
    if ($('status').textContent !== 'Live') show('Live', 'live', '');
  } else if (Date.now() - lastProgressAt > FROZEN_AFTER_MS) {
    show('No picture', 'warn', 'No picture from camera. Check the camera device is on and the page is open.');
  }
}, 2000);

function onServerError(e) {
  switch (e.detail.error) {
    case 'no-camera':
      show('Offline', 'warn', 'Camera offline, retrying…');
      retryJoin(5000);
      break;
    case 'room-busy':
      show('Busy', 'warn', 'Someone else is already watching this camera.');
      retryJoin(10000);
      break;
    case 'bad-password':
      fail('This invite link is wrong or expired.');
      break;
    case 'locked':
      fail('Too many wrong attempts. Try again later.');
      break;
    default:
      retryJoin(5000);
  }
}

function init() {
  if (!CODE_RE.test(code) || !password) {
    show('Stopped', 'error', 'Invalid invite link.');
    $('mute').disabled = true;
    $('fullscreen').disabled = true;
    return;
  }
  $('room-code').textContent = `Room ${code}`;

  signal = new SignalClient();
  signal.addEventListener('open', join);
  signal.addEventListener('close', () => {
    if (stopped) return;
    clearTimeout(retryTimer);
    closePeer();
    show('Reconnecting…', 'warn', 'Lost connection to the server. Reconnecting…');
  });
  signal.addEventListener('joined', onJoined);
  signal.addEventListener('error', onServerError);
  signal.addEventListener('peer-left', () => {
    closePeer();
    show('Offline', 'warn', 'Camera offline, retrying…');
    retryJoin(5000);
  });
  signal.connect();
}

$('mute').addEventListener('click', () => {
  video.muted = !video.muted;
  $('mute').textContent = video.muted ? 'Unmute' : 'Mute';
  if (!video.muted) video.play().catch(() => {});
});

$('fullscreen').addEventListener('click', () => {
  const box = $('video-box');
  if (document.fullscreenElement) document.exitFullscreen();
  else if (box.requestFullscreen) box.requestFullscreen().catch(() => {});
  else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
});

init();
