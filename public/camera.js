import { SignalClient } from './signal.js';
import { createPeer } from './rtc.js';

const STORAGE_KEY = 'cctv.room';
const $ = (id) => document.getElementById(id);
const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 } };

let signal = null;
let stream = null;
let peer = null;
let facingMode = 'environment';
let wakeLock = null;
let room = null; // { code, password }
let iceConfig = { iceServers: [] };
let switching = false;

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

function showNote(text) {
  $('note').textContent = text;
  $('note').hidden = !text;
}

function videoConstraints(mode) {
  return { ...VIDEO, facingMode: mode };
}

/** Camera + mic if possible; falls back to camera only when the mic is missing or blocked. */
async function openStream() {
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ video: videoConstraints(facingMode), audio: true }), audio: true };
  } catch (err) {
    if (err?.name === 'NotReadableError') throw err;
    const video = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(facingMode) });
    return { stream: video, audio: false };
  }
}

function startErrorMessage(err) {
  switch (err?.name) {
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
      return 'The camera is being used by another app. Close it and try again.';
    default:
      return 'Camera access was blocked. Allow camera access for this site and try again.';
  }
}

async function start() {
  showError('');
  if (!navigator.mediaDevices?.getUserMedia) {
    showError('This browser cannot use the camera here. Open the page over https in Chrome or Safari.');
    return;
  }
  $('start').disabled = true;
  let opened;
  try {
    opened = await openStream();
  } catch (err) {
    $('start').disabled = false;
    showError(startErrorMessage(err));
    return;
  }
  stream = opened.stream;
  watchVideoTrack(stream.getVideoTracks()[0]);
  showNote(opened.audio ? '' : 'No microphone access — streaming video only.');
  $('preview').srcObject = stream;
  $('idle').hidden = true;
  $('live').hidden = false;
  setStatus('Connecting…');
  requestWakeLock();

  const client = new SignalClient();
  signal = client;
  // Ignore events from a client that has since been stopped or replaced.
  const on = (type, fn) => client.addEventListener(type, (e) => { if (signal === client) fn(e); });
  on('open', registerRoom);
  on('close', () => { closePeer(); setStatus('Reconnecting…', 'warn'); });
  on('created', onCreated);
  on('error', onServerError);
  on('watcher-joined', onWatcherJoined);
  on('peer-left', () => { closePeer(); setStatus('Waiting for watcher'); });
  client.connect();
}

function registerRoom() {
  const saved = room ?? loadRoom();
  if (saved?.code && saved?.password) signal.send({ type: 'resume', code: saved.code, password: saved.password });
  else signal.send({ type: 'create' });
}

function onCreated(e) {
  const { code, password, iceServers } = e.detail;
  room = { code, password };
  if (Array.isArray(iceServers)) iceConfig = { iceServers };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(room));
  $('code').textContent = code;
  $('link').value = `${location.origin}/w/${code}#k=${password}`;
  if (!peer) setStatus('Waiting for watcher');
}

function onServerError(e) {
  const { error } = e.detail;
  if (error === 'replaced') {
    // The same room was started in another tab or window: let that one have it.
    teardown();
    showError('This camera is now running in another tab or window.');
    return;
  }
  if (error === 'bad-password' || error === 'bad-request') {
    // Saved room can't be resumed (code was claimed by someone else) — start fresh.
    room = null;
    localStorage.removeItem(STORAGE_KEY);
    signal.send({ type: 'create' });
  }
}

async function onWatcherJoined() {
  closePeer();
  if (!stream) return;
  const pc = createPeer(iceConfig, signal, {
    onState: (state) => {
      if (pc !== peer) return;
      if (state === 'connected') setStatus('Watcher connected', 'live');
      else if (state === 'failed') setStatus('Watcher could not connect', 'warn');
    },
  });
  peer = pc;
  for (const track of stream.getTracks()) pc.addTrack(track, stream);
  setStatus('Watcher connecting…');
  try {
    const offer = await pc.createOffer();
    if (pc !== peer) return;
    await pc.setLocalDescription(offer);
    if (pc !== peer) return;
    signal.send({ type: 'signal', data: { description: pc.localDescription.toJSON() } });
  } catch (err) {
    if (pc === peer) console.warn('offer failed', err);
  }
}

function closePeer() {
  if (peer) { peer.close(); peer = null; }
}

/** Puts a new video track in the stream, the preview and the live connection. */
async function useVideoTrack(newTrack) {
  const oldTrack = stream.getVideoTracks()[0];
  if (oldTrack) { stream.removeTrack(oldTrack); oldTrack.onended = null; oldTrack.stop(); }
  stream.addTrack(newTrack);
  watchVideoTrack(newTrack);
  $('preview').srcObject = stream;
  const senders = peer?.getSenders() ?? [];
  const sender = senders.find((s) => s.track?.kind === 'video') ?? senders.find((s) => !s.track);
  if (sender) await sender.replaceTrack(newTrack).catch(() => {});
}

async function openVideoTrack(mode) {
  const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(mode) });
  return s.getVideoTracks()[0];
}

/** If the camera stops on its own (another app took it, OS paused it), try to get it back. */
function watchVideoTrack(track) {
  track.onended = async () => {
    if (!stream || switching) return;
    setStatus('Camera interrupted — restarting…', 'warn');
    try {
      await useVideoTrack(await openVideoTrack(facingMode));
      setStatus(peer?.connectionState === 'connected' ? 'Watcher connected' : 'Waiting for watcher',
        peer?.connectionState === 'connected' ? 'live' : '');
    } catch {
      setStatus('Camera stopped — tap Stop, then Start camera', 'error');
    }
  };
}

async function switchCamera() {
  if (!stream || switching) return;
  switching = true;
  $('switch').disabled = true;
  const previous = facingMode;
  const next = previous === 'environment' ? 'user' : 'environment';
  // Many phones can't open two cameras at once, so release the current one first.
  const oldTrack = stream.getVideoTracks()[0];
  if (oldTrack) { oldTrack.onended = null; oldTrack.stop(); }
  try {
    await useVideoTrack(await openVideoTrack(next));
    facingMode = next;
  } catch {
    try {
      await useVideoTrack(await openVideoTrack(previous));
    } catch {
      setStatus('Camera stopped — tap Stop, then Start camera', 'error');
    }
  } finally {
    switching = false;
    $('switch').disabled = false;
  }
}

/** Ends the local session without touching the saved room. */
function teardown() {
  signal?.close();
  signal = null;
  closePeer();
  stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  stream = null;
  room = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  $('preview').srcObject = null;
  $('code').textContent = '';
  $('link').value = '';
  showNote('');
  $('live').hidden = true;
  $('idle').hidden = false;
  $('start').disabled = false;
}

function stop() {
  signal?.send({ type: 'stop' });
  localStorage.removeItem(STORAGE_KEY);
  teardown();
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) {
    showNote([$('note').textContent, 'This browser may let the screen sleep — turn off auto-lock in settings.']
      .filter(Boolean).join(' '));
    return;
  }
  try {
    wakeLock = await navigator.wakeLock.request('screen');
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
