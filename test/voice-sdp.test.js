import test from 'node:test';
import assert from 'node:assert/strict';
import { tuneOpus } from '../public/game/voice.js';

const sdp = ['m=audio 9 UDP/TLS/RTP/SAVPF 111 63', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', 'a=rtpmap:63 red/48000/2', ''].join('\r\n');

test('tuneOpus adds speech settings to the Opus line and keeps the rest', () => {
  const tuned = tuneOpus(sdp);
  const line = tuned.split('\r\n').find(row => row.startsWith('a=fmtp:111'));
  for (const setting of ['minptime=10', 'useinbandfec=1', 'usedtx=1', 'stereo=0', 'maxaveragebitrate=32000']) assert.ok(line.includes(setting), setting);
  assert.ok(tuned.includes('a=rtpmap:63 red/48000/2'));
});

test('tuneOpus adds a missing fmtp line and leaves descriptions without Opus alone', () => {
  const bare = ['a=rtpmap:111 opus/48000/2', 'a=rtcp-fb:111 nack'].join('\r\n');
  assert.match(tuneOpus(bare), /a=fmtp:111 .*usedtx=1/);
  assert.equal(tuneOpus('v=0\r\nm=audio 9 RTP/AVP 0'), 'v=0\r\nm=audio 9 RTP/AVP 0');
});
