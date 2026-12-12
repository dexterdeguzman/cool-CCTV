import { SignalClient } from './signal.js';
import { getIceConfig, createPeer } from './rtc.js';

const STORAGE_KEY = 'cctv.room';
const $ = (id) => document.getElementById(id);

let signal = null;
let stream = null;
let peer = null;
let facingMode = 'environment';
let wakeLock = null;
let room = null; // { code, password }

function loadRoom() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { return null; }
}

function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').className = `badge ${kind}`;
}

function showError(text) {
  $('start-error').textContent = text;
  $('start-error').hidden = !text;
}

async function getStream() {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: true,
  });
}

async function start() {
  showError('');
  if (!navigator.mediaDevices?.getUserMedia) {
    showError('This browser cannot use the camera here. Open the page over https in Chrome or Safari.');
    return;
  }
  $('start').disabled = true;
  try {
    stream = await getStream();
  } catch (err) {
    $('start').disabled = false;
    showError(err?.name === 'NotFoundError'
      ? 'No camera was found on this device.'
      : 'Camera access was blocked. Allow camera and microphone for this site and try again.');
    return;
  }
  $('preview').srcObject = stream;
  $('idle').hidden = true;
  $('live').hidden = false;
  setStatus('Connecting…');
  requestWakeLock();

  signal = new SignalClient();
  signal.addEventListener('open', registerRoom);
  signal.addEventListener('close', () => { closePeer(); setStatus('Reconnecting…', 'warn'); });
  signal.addEventListener('created', onCreated);
  signal.addEventListener('error', onServerError);
  signal.addEventListener('watcher-joined', onWatcherJoined);
  signal.addEventListener('peer-left', () => { closePeer(); setStatus('Waiting for watcher'); });
  signal.connect();
}

function registerRoom() {
  const saved = room ?? loadRoom();
  if (saved?.code && saved?.password) signal.send({ type: 'resume', code: saved.code, password: saved.password });
  else signal.send({ type: 'create' });
}

function onCreated(e) {
  const { code, password } = e.detail;
  room = { code, password };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(room));
  $('code').textContent = code;
  $('link').value = `${location.origin}/w/${code}#k=${password}`;
  if (!peer) setStatus('Waiting for watcher');
}

function onServerError(e) {
  const { error } = e.detail;
  if (error === 'bad-password' || error === 'bad-request') {
    // Saved room can't be resumed (code was claimed by someone else) — start fresh.
    room = null;
    localStorage.removeItem(STORAGE_KEY);
    signal.send({ type: 'create' });
  }
}

async function onWatcherJoined() {
  const config = await getIceConfig();
  closePeer();
  if (!stream) return;
  const pc = createPeer(config, signal, {
    onState: (state) => {
      if (pc !== peer) return;
      if (state === 'connected') setStatus('Watcher connected', 'live');
      else if (state === 'failed') setStatus('Watcher could not connect', 'warn');
    },
  });
  peer = pc;
  for (const track of stream.getTracks()) pc.addTrack(track, stream);
  setStatus('Watcher connecting…');
  await pc.setLocalDescription(await pc.createOffer());
  signal.send({ type: 'signal', data: { description: pc.localDescription.toJSON() } });
}

function closePeer() {
  if (peer) { peer.close(); peer = null; }
}

async function switchCamera() {
  const next = facingMode === 'environment' ? 'user' : 'environment';
  let newTrack;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: next } });
    newTrack = s.getVideoTracks()[0];
  } catch {
    return; // only one camera, or blocked — keep the current one
  }
  facingMode = next;
  const oldTrack = stream.getVideoTracks()[0];
  const sender = peer?.getSenders().find((s) => s.track?.kind === 'video');
  if (sender) await sender.replaceTrack(newTrack);
  stream.removeTrack(oldTrack);
  stream.addTrack(newTrack);
  oldTrack.stop();
  $('preview').srcObject = stream;
}

function stop() {
  signal?.send({ type: 'stop' });
  signal?.close();
  signal = null;
  closePeer();
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  room = null;
  localStorage.removeItem(STORAGE_KEY);
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  $('preview').srcObject = null;
  $('code').textContent = '';
  $('link').value = '';
  $('live').hidden = true;
  $('idle').hidden = false;
  $('start').disabled = false;
}

async function requestWakeLock() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && stream) requestWakeLock();
});

$('start').addEventListener('click', start);
$('stop').addEventListener('click', stop);
$('switch').addEventListener('click', switchCamera);
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('link').value);
  } catch {
    $('link').select();
    document.execCommand('copy');
  }
  $('copy').textContent = 'Copied';
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
});
if (navigator.share) {
  $('share').hidden = false;
  $('share').addEventListener('click', () => {
    navigator.share({ title: 'cool-CCTV camera', url: $('link').value }).catch(() => {});
  });
}
