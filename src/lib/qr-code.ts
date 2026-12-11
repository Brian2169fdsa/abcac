// ABCAC — dependency-free QR Code encoder (ISO/IEC 18004, Model 2).
//
// Used to print a "scan to verify" code on the member certificate and wallet
// card. Everything is computed locally (no QR web service, no npm package):
// byte mode, error-correction level M, versions 1–10 (up to 213 bytes — a
// verify URL is ~60–90). Returns a plain boolean matrix so the caller can draw
// it as PDF rectangles or an inline SVG.

/** `modules[y][x]` is true for a dark module. No quiet zone is included. */
export interface QrCode {
  version: number;
  size: number;
  modules: boolean[][];
}

interface VersionSpec {
  /** Error-correction codewords per block (level M). */
  ecPerBlock: number;
  /** [block count, data codewords per block] groups, in order. */
  groups: Array<[number, number]>;
  /** Alignment pattern centre coordinates. */
  align: number[];
}

// Level M block structure + alignment centres for versions 1–10.
const VERSIONS: VersionSpec[] = [
  { ecPerBlock: 10, groups: [[1, 16]], align: [] },
  { ecPerBlock: 16, groups: [[1, 28]], align: [6, 18] },
  { ecPerBlock: 26, groups: [[1, 44]], align: [6, 22] },
  { ecPerBlock: 18, groups: [[2, 32]], align: [6, 26] },
  { ecPerBlock: 24, groups: [[2, 43]], align: [6, 30] },
  { ecPerBlock: 16, groups: [[4, 27]], align: [6, 34] },
  { ecPerBlock: 18, groups: [[4, 31]], align: [6, 22, 38] },
  { ecPerBlock: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { ecPerBlock: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { ecPerBlock: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
];

export const QR_MAX_VERSION = VERSIONS.length;

function dataCodewords(spec: VersionSpec): number {
  return spec.groups.reduce((sum, [count, size]) => sum + count * size, 0);
}

/** Bits used by the byte-mode character count field. */
function countBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

/** Largest byte payload a version can carry at level M. */
export function qrByteCapacity(version: number): number {
  const spec = VERSIONS[version - 1];
  if (!spec) throw new RangeError(`Unsupported QR version ${version}`);
  return Math.floor((dataCodewords(spec) * 8 - 4 - countBits(version)) / 8);
}

// ── GF(256) arithmetic (polynomial 0x11D) ─────────────────────────────────────
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

/** Reed–Solomon generator polynomial of the given degree (leading 1 omitted). */
function rsGenerator(degree: number): number[] {
  const poly = new Array<number>(degree).fill(0);
  poly[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      poly[j] = gfMul(poly[j], root);
      if (j + 1 < degree) poly[j] ^= poly[j + 1];
    }
    root = gfMul(root, 2);
  }
  return poly;
}

function rsRemainder(data: number[], generator: number[]): number[] {
  const rem = new Array<number>(generator.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ (rem.shift() as number);
    rem.push(0);
    for (let i = 0; i < generator.length; i++) rem[i] ^= gfMul(generator[i], factor);
  }
  return rem;
}

/** UTF-8 bytes of a string (TextEncoder exists in browsers and Node ≥ 11). */
function utf8(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

/** Data codewords (mode + count + payload + terminator + padding) for a version. */
function buildDataCodewords(bytes: number[], version: number): number[] {
  const capacityBits = dataCodewords(VERSIONS[version - 1]) * 8;
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, countBits(version));
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacityBits - bits.length)); // terminator
  push(0, (8 - (bits.length % 8)) % 8); // byte-align
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) push(pad, 8);

  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    out.push(byte);
  }
  return out;
}

/** Split into blocks, append EC codewords, and interleave. */
function interleave(data: number[], spec: VersionSpec): number[] {
  const generator = rsGenerator(spec.ecPerBlock);
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (const [count, size] of spec.groups) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + size);
      offset += size;
      dataBlocks.push(block);
      ecBlocks.push(rsRemainder(block, generator));
    }
  }
  const out: number[] = [];
  const longest = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < longest; i++) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) out.push(block[i]);
  }
  return out;
}

type Grid = { size: number; dark: boolean[][]; reserved: boolean[][] };

function newGrid(size: number): Grid {
  const make = () => Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  return { size, dark: make(), reserved: make() };
}

function setFunction(g: Grid, x: number, y: number, dark: boolean) {
  if (x < 0 || y < 0 || x >= g.size || y >= g.size) return;
  g.dark[y][x] = dark;
  g.reserved[y][x] = true;
}

function drawFinder(g: Grid, cx: number, cy: number) {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunction(g, cx + dx, cy + dy, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignment(g: Grid, cx: number, cy: number) {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      setFunction(g, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
}

/** 15-bit format information for level M + the given mask. */
function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask; // level M = 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFormat(g: Grid, mask: number) {
  const bits = formatBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  // Around the top-left finder.
  for (let i = 0; i <= 5; i++) setFunction(g, 8, i, bit(i));
  setFunction(g, 8, 7, bit(6));
  setFunction(g, 8, 8, bit(7));
  setFunction(g, 7, 8, bit(8));
  for (let i = 9; i < 15; i++) setFunction(g, 14 - i, 8, bit(i));
  // Split copy: top-right and bottom-left.
  for (let i = 0; i < 8; i++) setFunction(g, g.size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) setFunction(g, 8, g.size - 15 + i, bit(i));
  setFunction(g, 8, g.size - 8, true); // always-dark module
}

function drawVersion(g: Grid, version: number) {
  if (version < 7) return;
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = g.size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setFunction(g, a, b, dark);
    setFunction(g, b, a, dark);
  }
}

function drawFunctionPatterns(g: Grid, version: number) {
  const spec = VERSIONS[version - 1];
  // Timing patterns.
  for (let i = 0; i < g.size; i++) {
    setFunction(g, 6, i, i % 2 === 0);
    setFunction(g, i, 6, i % 2 === 0);
  }
  // Finders (with separators).
  drawFinder(g, 3, 3);
  drawFinder(g, g.size - 4, 3);
  drawFinder(g, 3, g.size - 4);
  // Alignment patterns, skipping the three finder corners.
  const last = spec.align.length - 1;
  spec.align.forEach((cy, i) => {
    spec.align.forEach((cx, j) => {
      const corner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!corner) drawAlignment(g, cx, cy);
    });
  });
  drawFormat(g, 0); // reserve; the real mask is written later
  drawVersion(g, version);
}

/** Zig-zag placement of the codeword bits into the non-function modules. */
function placeData(g: Grid, codewords: number[]) {
  let i = 0;
  const totalBits = codewords.length * 8;
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip the vertical timing column
    for (let vert = 0; vert < g.size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? g.size - 1 - vert : vert;
        if (g.reserved[y][x]) continue;
        if (i < totalBits) {
          g.dark[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
          i++;
        }
      }
    }
  }
}

const MASKS: Array<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(g: Grid, mask: number) {
  const fn = MASKS[mask];
  for (let y = 0; y < g.size; y++) {
    for (let x = 0; x < g.size; x++) {
      if (!g.reserved[y][x] && fn(x, y)) g.dark[y][x] = !g.dark[y][x];
    }
  }
}

/** Standard four-rule mask penalty score (lower is better). */
function penalty(g: Grid): number {
  const n = g.size;
  let score = 0;
  const line = (get: (i: number) => boolean) => {
    // Rule 1: runs of 5+ same-colour modules.
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && get(i) === get(i - 1)) {
        run++;
      } else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    // Rule 3: finder-like 1:1:3:1:1 pattern with 4 light modules on a side.
    for (let i = 0; i + 11 <= n; i++) {
      const bits: boolean[] = [];
      for (let k = 0; k < 11; k++) bits.push(get(i + k));
      const a = [true, false, true, true, true, false, true, false, false, false, false];
      const b = [false, false, false, false, true, false, true, true, true, false, true];
      if (bits.every((v, k) => v === a[k]) || bits.every((v, k) => v === b[k])) score += 40;
    }
  };
  for (let y = 0; y < n; y++) line((i) => g.dark[y][i]);
  for (let x = 0; x < n; x++) line((i) => g.dark[i][x]);
  // Rule 2: 2×2 blocks of one colour.
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const c = g.dark[y][x];
      if (c === g.dark[y][x + 1] && c === g.dark[y + 1][x] && c === g.dark[y + 1][x + 1]) score += 3;
    }
  }
  // Rule 4: dark/light balance.
  let dark = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (g.dark[y][x]) dark++;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/**
 * Encode text as a QR Code (byte mode, level M). Throws a RangeError when the
 * text is empty or too long for the supported versions (213 UTF-8 bytes).
 */
export function encodeQr(text: string): QrCode {
  const bytes = utf8(text);
  if (bytes.length === 0) throw new RangeError("QR payload is empty");
  let version = 0;
  for (let v = 1; v <= QR_MAX_VERSION; v++) {
    if (bytes.length <= qrByteCapacity(v)) {
      version = v;
      break;
    }
  }
  if (!version) throw new RangeError("QR payload is too long");

  const spec = VERSIONS[version - 1];
  const codewords = interleave(buildDataCodewords(bytes, version), spec);
  const g = newGrid(version * 4 + 17);
  drawFunctionPatterns(g, version);
  placeData(g, codewords);

  let best = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < MASKS.length; mask++) {
    applyMask(g, mask);
    drawFormat(g, mask);
    const score = penalty(g);
    if (score < bestScore) {
      bestScore = score;
      best = mask;
    }
    applyMask(g, mask); // XOR again to undo
  }
  applyMask(g, best);
  drawFormat(g, best);

  return { version, size: g.size, modules: g.dark };
}

/**
 * Render a QR Code as a standalone inline SVG string (one path, crisp edges),
 * including the 4-module quiet zone the spec requires.
 */
export function qrToSvg(qr: QrCode, opts: { pixelSize?: number; quiet?: number; title?: string } = {}): string {
  const quiet = opts.quiet ?? 4;
  const total = qr.size + quiet * 2;
  const px = opts.pixelSize ?? total * 4;
  let d = "";
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.modules[y][x]) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  const title = opts.title
    ? `<title>${opts.title.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)}</title>`
    : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${total} ${total}" ` +
    `shape-rendering="crispEdges" role="img">${title}<rect width="${total}" height="${total}" fill="#fff"/>` +
    `<path d="${d}" fill="#000"/></svg>`
  );
}
