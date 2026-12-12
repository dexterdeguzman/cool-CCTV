import { SignalClient } from './signal.js';
import { getIceConfig, createPeer } from './rtc.js';

const $ = (id) => document.getElementById(id);
const video = $('video');

const code = decodeURIComponent(location.pathname.split('/')[2] ?? '').toUpperCase();
const password = new URLSearchParams(location.hash.slice(1)).get('k');

let signal = null;
let peer = null;
let retryTimer = null;
let stopped = false;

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

async function onJoined() {
  const config = await getIceConfig();
  closePeer();
  show('Connecting…', 'warn', 'Connecting to camera…');
  const pc = createPeer(config, signal, {
    onTrack: (e) => {
      if (pc !== peer) return;
      if (video.srcObject !== e.streams[0]) video.srcObject = e.streams[0];
    },
    onState: (state) => {
      if (pc !== peer) return;
      if (state === 'connected') show('Live', 'live', '');
      else if (state === 'disconnected') show('Reconnecting…', 'warn', '');
      else if (state === 'failed') {
        closePeer();
        show('Retrying…', 'warn',
          "Couldn't connect directly (the network may be blocking it). Retrying…");
        retryJoin(5000);
      }
    },
  });
  peer = pc;
}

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
  if (!/^[A-Z0-9]{6}$/.test(code) || !password) {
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
