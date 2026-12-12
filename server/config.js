export function iceConfig(env = process.env) {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (env.TURN_URL && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    iceServers.push({ urls: env.TURN_URL, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL });
  }
  return { iceServers };
}
