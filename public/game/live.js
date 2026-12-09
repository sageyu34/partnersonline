// The live connection to the room: one WebSocket over which the server pushes every change (and voice-chat setup messages),
// so the page does not have to keep asking. If it cannot connect, the page falls back to asking every couple of seconds.
const PING_MS = 25000;
const DEAD_MS = 70000;

export function createLive({ onRoom = () => {}, onVoice = () => {}, onChange = () => {}, onClosed = () => {} } = {}) {
  let ws = null;
  let code = '';
  let want = false;
  let open = false; // true once the server has said hello
  let retry = 0;
  let retryTimer;
  let pingTimer;
  let lastSeen = 0;

  const setOpen = value => {
    if (open === value) return;
    open = value;
    onChange(open);
  };
  const url = roomCode => `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/rooms/${roomCode}/ws`;

  function schedule() {
    if (!want) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(start, Math.min(15000, 1000 * 2 ** Math.min(retry++, 4)));
  }

  function start() {
    if (!want || !code || typeof WebSocket === 'undefined') return;
    let socket;
    try {
      socket = new WebSocket(url(code));
    } catch {
      schedule();
      return;
    }
    ws = socket;
    lastSeen = Date.now();
    socket.onmessage = event => {
      lastSeen = Date.now();
      if (event.data === 'pong') return;
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!open) { retry = 0; setOpen(true); }
      if (data.t === 'room') onRoom(data.room);
      else if (data.t === 'voice') onVoice(data.msg);
      else if (data.t === 'closed') onClosed();
    };
    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      clearInterval(pingTimer);
      setOpen(false);
      schedule();
    };
    socket.onerror = () => { try { socket.close(); } catch { /* closing anyway */ } };
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (socket.readyState !== 1) return;
      if (Date.now() - lastSeen > DEAD_MS) socket.close();
      else socket.send('ping');
    }, PING_MS);
  }

  function disconnect() {
    want = false;
    clearTimeout(retryTimer);
    clearInterval(pingTimer);
    const socket = ws;
    ws = null;
    code = '';
    setOpen(false);
    try { socket?.close(); } catch { /* already closed */ }
  }

  return {
    /** Idempotent: does nothing if this room's socket is already open or opening. */
    connect(roomCode) {
      if (!roomCode) return;
      if (roomCode === code && want && ws && ws.readyState <= 1) return;
      disconnect();
      code = roomCode;
      want = true;
      retry = 0;
      start();
    },
    /** Called when the page comes back to the foreground: reconnect now instead of waiting for the next retry. */
    ensure() {
      if (!want || (ws && ws.readyState <= 1)) return;
      clearTimeout(retryTimer);
      retry = 0;
      start();
    },
    disconnect,
    isOpen: () => open && ws?.readyState === 1,
    send(message) {
      if (!open || ws?.readyState !== 1) return false;
      try {
        ws.send(JSON.stringify(message));
        return true;
      } catch {
        return false;
      }
    },
  };
}
