// WebRTC helpers shared by the camera and watcher pages.

let cachedConfig = null;

export async function getIceConfig() {
  if (cachedConfig) return cachedConfig;
  try {
    const res = await fetch('/config');
    cachedConfig = await res.json();
  } catch {
    cachedConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  }
  return cachedConfig;
}

/**
 * Creates a peer connection wired to the signaling client.
 * Call pc.close() (and it detaches itself from signal) when done.
 */
export function createPeer(config, signal, { onTrack, onState } = {}) {
  const pc = new RTCPeerConnection(config);
  const pendingCandidates = [];

  pc.onicecandidate = (e) => {
    if (e.candidate) signal.send({ type: 'signal', data: { candidate: e.candidate.toJSON() } });
  };
  pc.ontrack = (e) => onTrack?.(e);
  pc.onconnectionstatechange = () => onState?.(pc.connectionState);

  const onSignal = async (e) => {
    const data = e.detail?.data;
    if (!data || pc.signalingState === 'closed') return;
    try {
      if (data.description) {
        await pc.setRemoteDescription(data.description);
        for (const c of pendingCandidates.splice(0)) await pc.addIceCandidate(c);
        if (data.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          signal.send({ type: 'signal', data: { description: pc.localDescription.toJSON() } });
        }
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
        else pendingCandidates.push(data.candidate);
      }
    } catch (err) {
      console.warn('signal handling failed', err);
    }
  };
  signal.addEventListener('signal', onSignal);

  const close = pc.close.bind(pc);
  pc.close = () => {
    signal.removeEventListener('signal', onSignal);
    close();
  };
  return pc;
}
