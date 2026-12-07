// Live voice chat: a small peer-to-peer audio mesh between the seated humans (at most four, so three connections each).
// Audio goes straight between phones (WebRTC); the server only relays the tiny offer/answer/ICE messages and keeps the
// host's two switches (voice on/off, everyone muted). The microphone is only opened after the player taps to join.

const POLL_MS = 800;
const SLOW_POLL_MS = 20000;
const HELLO_MS = 5000;
const STALE_MS = 16000;
const SPEAKING_LEVEL = 0.035;
const VOICE_BITRATE = 32000; // bits per second: plenty for speech, and three calls per phone add up on mobile data

/**
 * Tunes the Opus line of a session description for speech: mono, forward error correction (survives packet loss),
 * silence suppression (DTX: a quiet player sends almost nothing) and a bitrate ceiling. These describe what this side
 * will receive, so each phone asks the others for exactly that. If anything looks unfamiliar the description is kept as is.
 */
export function tuneOpus(sdp) {
  try {
    const type = /^a=rtpmap:(\d+) opus\/48000\/2/m.exec(sdp)?.[1];
    if (!type) return sdp;
    const wanted = { stereo: 0, 'sprop-stereo': 0, useinbandfec: 1, usedtx: 1, maxaveragebitrate: VOICE_BITRATE };
    const line = new RegExp(`^a=fmtp:${type} (.*)$`, 'm');
    const found = line.exec(sdp);
    if (!found) return sdp.replace(new RegExp(`^(a=rtpmap:${type} .*)$`, 'm'), `$1\r\na=fmtp:${type} ${Object.entries(wanted).map(([k, v]) => `${k}=${v}`).join(';')}`);
    const settings = new Map(found[1].split(';').filter(Boolean).map(item => item.split('=')));
    for (const [key, value] of Object.entries(wanted)) settings.set(key, String(value));
    return sdp.replace(line, `a=fmtp:${type} ${[...settings].map(([k, v]) => `${k}=${v}`).join(';')}`);
  } catch {
    return sdp;
  }
}

export function createVoice({ endpoint, live = null, onChange = () => {}, onSpeaking = () => {} }) {
  let joined = false;
  let muted = false;
  let locked = false;
  let enabled = true;
  let me = -1;
  let host = false;
  let stream = null;
  let after = 0;
  let ice = [{ urls: ['stun:stun.l.google.com:19302'] }];
  let error = '';
  let pollTimer;
  let helloTimer;
  let levelTimer;
  let audioContext;
  const peers = new Map(); // seat -> { pc, audio, queued, stream, analyser, state }
  const seen = new Map(); // seat -> last hello
  const speaking = new Set();
  let generation = 0;

  const state = () => ({
    joined, muted, locked, enabled, error,
    connected: [...peers.entries()].filter(([, peer]) => peer.state === 'connected').map(([seat]) => seat),
    connecting: [...peers.entries()].filter(([, peer]) => peer.state !== 'connected').map(([seat]) => seat),
    talking: [...speaking],
  });
  const changed = () => onChange(state());

  async function call(path, init) {
    const base = typeof endpoint === 'function' ? endpoint() : endpoint;
    const response = await fetch(`${base}/voice${path}`, { credentials: 'same-origin', cache: 'no-store', ...init });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? 'Voice chat is unavailable.');
    return body;
  }
  // Setup messages travel over the room's live connection when it is up (nothing is polled); otherwise over plain requests.
  const post = (kind, to, data = null) => {
    if (live?.isOpen() && live.send({ t: 'voice', kind, to, data })) return Promise.resolve();
    return call('', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, to, data }),
    }).catch(() => {});
  };
  const sweep = () => { for (const [seat, at] of seen) if (Date.now() - at > STALE_MS) dropPeer(seat); };

  function applyMic() {
    for (const track of stream?.getAudioTracks() ?? []) track.enabled = !muted;
  }

  function watchLevel(seat, mediaStream) {
    try {
      audioContext ??= new (globalThis.AudioContext ?? globalThis.webkitAudioContext)();
      audioContext.resume?.();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      audioContext.createMediaStreamSource(mediaStream).connect(analyser);
      return { seat, analyser, data: new Uint8Array(analyser.fftSize) };
    } catch {
      return null;
    }
  }
  const meters = new Map();
  function startMeters() {
    clearInterval(levelTimer);
    levelTimer = setInterval(() => {
      if (document.hidden) return; // nobody is looking at the speaking rings, so skip the work
      let dirty = false;
      for (const [seat, meter] of meters) {
        meter.analyser.getByteTimeDomainData(meter.data);
        let sum = 0;
        for (const value of meter.data) sum += ((value - 128) / 128) ** 2;
        const loud = Math.sqrt(sum / meter.data.length) > SPEAKING_LEVEL && !(seat === me && muted);
        if (loud !== speaking.has(seat)) {
          loud ? speaking.add(seat) : speaking.delete(seat);
          onSpeaking(seat, loud);
          dirty = true;
        }
      }
      if (dirty) changed();
    }, 160);
  }

  function dropPeer(seat) {
    const peer = peers.get(seat);
    if (!peer) return;
    peers.delete(seat);
    seen.delete(seat);
    meters.delete(seat);
    if (speaking.delete(seat)) onSpeaking(seat, false);
    try { peer.pc.close(); } catch { /* already closed */ }
    peer.audio.srcObject = null;
    peer.audio.remove();
    changed();
  }

  function makePeer(seat) {
    const pc = new RTCPeerConnection({ iceServers: ice });
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    audio.hidden = true;
    document.body.append(audio);
    const peer = { pc, audio, queued: [], state: 'connecting' };
    peers.set(seat, peer);
    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      try {
        const parameters = sender?.getParameters?.();
        if (parameters) {
          parameters.encodings = parameters.encodings?.length ? parameters.encodings : [{}];
          parameters.encodings[0].maxBitrate = VOICE_BITRATE;
          sender.setParameters(parameters).catch(() => {});
        }
      } catch { /* the bitrate ceiling is optional */ }
    }
    pc.onicecandidate = ({ candidate }) => candidate && post('ice', seat, candidate.toJSON());
    pc.ontrack = ({ streams }) => {
      audio.srcObject = streams[0];
      audio.play?.().catch(() => {});
      const meter = watchLevel(seat, streams[0]);
      if (meter) meters.set(seat, meter);
    };
    pc.onconnectionstatechange = () => {
      peer.state = pc.connectionState;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropPeer(seat);
      else if (pc.connectionState === 'disconnected') setTimeout(() => peers.get(seat) === peer && pc.connectionState === 'disconnected' && dropPeer(seat), 4000);
      changed();
    };
    changed();
    return peer;
  }

  async function offerTo(seat) {
    const peer = peers.get(seat) ?? makePeer(seat);
    const offer = await peer.pc.createOffer();
    const description = { type: offer.type, sdp: tuneOpus(offer.sdp) };
    await peer.pc.setLocalDescription(description);
    await post('offer', seat, description);
  }

  async function handle({ from, kind, data }) {
    if (!joined) return;
    if (kind === 'hello') {
      const known = seen.has(from);
      seen.set(from, Date.now());
      if (!known && me < from && !peers.has(from)) await offerTo(from); // the lower seat always makes the call
    } else if (kind === 'offer') {
      dropPeer(from); // a fresh offer means they restarted: start over
      const peer = makePeer(from);
      seen.set(from, Date.now());
      await peer.pc.setRemoteDescription(data);
      for (const candidate of peer.queued.splice(0)) await peer.pc.addIceCandidate(candidate).catch(() => {});
      const answer = await peer.pc.createAnswer();
      const description = { type: answer.type, sdp: tuneOpus(answer.sdp) };
      await peer.pc.setLocalDescription(description);
      await post('answer', from, description);
    } else if (kind === 'answer') {
      const peer = peers.get(from);
      if (peer && peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setRemoteDescription(data);
        for (const candidate of peer.queued.splice(0)) await peer.pc.addIceCandidate(candidate).catch(() => {});
      }
    } else if (kind === 'ice') {
      const peer = peers.get(from);
      if (!peer) return;
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data).catch(() => {});
      else peer.queued.push(data);
    } else if (kind === 'bye') {
      dropPeer(from);
    }
  }

  async function poll() {
    const run = generation;
    try {
      const { msgs, last, ice: servers } = await call(`?after=${after}`);
      if (run !== generation) return;
      after = Math.max(after, last);
      if (Array.isArray(servers) && servers.length) ice = servers;
      for (const msg of msgs) await handle(msg).catch(() => {});
      sweep();
    } catch {
      /* try again on the next tick */
    }
    if (run === generation && joined) pollTimer = setTimeout(poll, live?.isOpen() ? SLOW_POLL_MS : POLL_MS); // pushed messages arrive on their own while the live connection is up
  }

  async function join() {
    if (joined) return;
    if (!enabled) {
      error = 'The host has turned voice chat off.';
      changed();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.RTCPeerConnection) {
      error = 'This browser cannot do voice chat.';
      changed();
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (failure) {
      error = failure?.name === 'NotAllowedError' ? 'Microphone is blocked. Allow it in your browser or app settings.' : 'No microphone found.';
      changed();
      return;
    }
    error = '';
    joined = true;
    muted = locked;
    generation += 1;
    applyMic();
    const meter = watchLevel(me, stream);
    if (meter) meters.set(me, meter);
    startMeters();
    after = 0;
    changed();
    await poll();
    post('hello', -1);
    helloTimer = setInterval(() => { post('hello', -1); sweep(); }, HELLO_MS);
  }

  function leave(notify = true) {
    if (!joined) return;
    joined = false;
    generation += 1;
    clearTimeout(pollTimer);
    clearInterval(helloTimer);
    clearInterval(levelTimer);
    if (notify) post('bye', -1);
    for (const seat of [...peers.keys()]) dropPeer(seat);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    meters.clear();
    audioContext?.close?.().catch?.(() => {});
    audioContext = undefined;
    if (speaking.delete(me)) onSpeaking(me, false);
    speaking.clear();
    changed();
  }

  function toggleMute() {
    if (!joined) return false;
    if (locked) return false;
    muted = !muted;
    applyMic();
    changed();
    return true;
  }

  /** Called with every room snapshot: applies the host's switches and tracks who we are. */
  function sync(room) {
    me = room.seat;
    host = room.host;
    enabled = room.voice?.on !== false;
    const wasLocked = locked;
    locked = room.voice?.muted === true && !host;
    if (joined) {
      if (me < 0 || !enabled) leave();
      else if (locked && !muted) {
        muted = true;
        applyMic();
      } else if (wasLocked && !locked) {
        muted = false; // the host unmuted everyone
        applyMic();
      }
    }
    changed();
  }

  /** A setup message pushed by the room's live connection. */
  const signal = message => { handle(message).catch(() => {}); };

  return { join, leave, toggleMute, sync, signal, state, isHost: () => host };
}
