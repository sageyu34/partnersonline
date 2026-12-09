// The "win page" as a picture: a banner, the winning team, and the final board, drawn on a canvas so it can be saved
// or shared. (The app blocks the system's own screenshots, so this is the sanctioned way to keep a result.)

const W = 1080;
const H = 1640;

const loadSvg = svg => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('Could not draw the board.'));
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
});

const toDataUrl = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** A picture made from SVG cannot load outside files, so the board artwork is embedded into it first. */
async function boardSvg(live) {
  const svg = live.cloneNode(true);
  for (const image of svg.querySelectorAll('image')) {
    const href = image.getAttribute('href');
    if (href && !href.startsWith('data:')) image.setAttribute('href', await toDataUrl(await (await fetch(href)).blob()));
  }
  svg.querySelectorAll('.hl, .tr, .hb').forEach(node => node.remove()); // on-screen highlights are CSS-only, not part of the picture
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', '1000');
  svg.setAttribute('height', '1000');
  return new XMLSerializer().serializeToString(svg);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** @returns {Promise<Blob>} a PNG of the result screen. */
/** Shrinks the text until it fits the width. */
function fit(ctx, text, width, weight, size) {
  for (let px = size; px >= 18; px -= 2) {
    ctx.font = `${weight} ${px}px system-ui, sans-serif`;
    if (ctx.measureText(text).width <= width) break;
  }
}

export async function winImage({ svgElement, win, names, colors, seatNames, bots = [], colorNames, deals }) {
  // a bot is marked "(bot)" unless its name already says so (Bot Green)
  const label = seat => `${seatNames[seat]}${bots[seat] && !/^bot\b/i.test(seatNames[seat]) ? ' (bot)' : ''}`;
  const board = await loadSvg(await boardSvg(svgElement));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#0a4f9f');
  sky.addColorStop(1, '#06245c');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  // PARTNERS in bubble letters
  const letters = 'PARTNERS'.split('');
  const size = 92;
  const start = (W - (letters.length * (size - 8) + 8)) / 2 + size / 2;
  letters.forEach((letter, index) => {
    const x = start + index * (size - 8);
    const bubble = ctx.createRadialGradient(x - 10, 96, 6, x, 110, size / 2);
    bubble.addColorStop(0, '#1a78d0');
    bubble.addColorStop(1, '#050a3a');
    ctx.beginPath();
    ctx.arc(x, 110, size / 2, 0, Math.PI * 2);
    ctx.fillStyle = bubble;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#000';
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '700 60px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, x, 114);
  });

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffd84d';
  ctx.font = '700 38px system-ui, sans-serif';
  ctx.fillText('🏆  WINNERS  🏆', W / 2, 250);
  ctx.fillStyle = '#fff';
  ctx.font = '800 76px system-ui, sans-serif';
  ctx.fillText(`${names[0]} + ${names[1]}`, W / 2, 340);

  // the two winners
  const pair = [win, win + 2];
  pair.forEach((seat, index) => {
    const cx = W / 2 + (index ? 190 : -190);
    ctx.beginPath();
    ctx.arc(cx - 120, 432, 34, 0, Math.PI * 2);
    ctx.fillStyle = colors[seat];
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = '#06245c';
    ctx.font = '800 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(names[index][0], cx - 120, 444);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    fit(ctx, label(seat), 380, 700, 40);
    ctx.fillText(label(seat), cx - 70, 446);
  });

  // who they beat
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffffcc';
  ctx.font = '600 32px system-ui, sans-serif';
  ctx.fillText('beat', W / 2, 510);
  [1 - win, 3 - win].forEach((seat, index) => {
    const cx = W / 2 + (index ? 190 : -190);
    ctx.beginPath();
    ctx.arc(cx - 120, 556, 26, 0, Math.PI * 2);
    ctx.fillStyle = colors[seat];
    ctx.globalAlpha = 0.85;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffffaa';
    ctx.stroke();
    ctx.fillStyle = '#06245c';
    ctx.font = '800 26px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(colorNames[seat][0], cx - 120, 566);
    ctx.fillStyle = '#ffffffdd';
    ctx.textAlign = 'left';
    fit(ctx, label(seat), 380, 600, 32);
    ctx.fillText(label(seat), cx - 80, 567);
  });

  // the final board
  ctx.save();
  roundRect(ctx, 40, 620, 1000, 1000 - 40, 36);
  ctx.clip();
  ctx.drawImage(board, 40, 600, 1000, 1000);
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffffcc';
  ctx.font = '600 28px system-ui, sans-serif';
  ctx.fillText(`${new Date().toLocaleDateString(undefined, { dateStyle: 'long' })}  ·  ${deals} deal${deals === 1 ? '' : 's'}`, W / 2, H - 22);

  return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not make the picture.'))), 'image/png'));
}

export const blobToBase64 = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
