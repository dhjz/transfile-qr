#!/usr/bin/env node
'use strict';

// 字符矩阵（黑框 + 32字校准行 + 纯前端模板匹配）离线编码 CLI（零依赖）
// 用法：
//   编码文件: node server.js <文件路径> [-o <输出PNG路径>]
//   编码文本: node server.js -t "<文本内容>" [-o <输出PNG路径>]
//   标准输入: echo "hello" | node server.js -
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// === 加载配置（同目录 config.js） ===
const cfgPath = path.join(__dirname, 'config.js');
let userCfg = {};
if (fs.existsSync(cfgPath)) {
  delete require.cache[require.resolve(cfgPath)];
  userCfg = require(cfgPath) || {};
}
const CFG = {
  charset: 'b32',
  header: 'bar',
  border: 'black',
  cal: true,
  ecc: 'light',
  cols: 'auto',
  maxRows: 0,
  scale: 2,
  compress: true,
  exportTxt: true,
  output: '',
  includeSpecInName: false,
  ...userCfg,
};

// === 协议常量（与 char-tool.html 保持 100% 一致） ===
// 单帧头 11B: [0..1] MAGIC('QM' 0x51,0x4D) | [2] flags(bit0=comp, bit1=isFile, bit2..3=ecc, bit4=b64, bit5=multi) | [3..6] payloadLen BE | [7..10] crc32 BE
// 多帧头 17B: 上述 11B + [11..14] fileId(整载荷CRC32) | [15] segIndex(0..254) | [16] segTotal(2..255)
// 元信息 48bit = magic(6b: 0x2b/0x2c 有校准行, 0x2d/0x2e 无校准行) | cols(8b) | dataRows(8b) | wireSymLen(16b) | ecc(2b) | crc8(8b)
//   header='bar':  放在顶部黑白条码行（50等宽块 = 1白护边 + 48bit + 1白护边）
//   header='text': 去掉黑白条码行与分隔黑条，直接编成开头 10字(b32)/8字(b64) 普通字符
const MAGIC_0 = 0x51, MAGIC_1 = 0x4d, HDR_SIZE = 11, MULTI_HDR_SIZE = 17;
const FLAG_COMP = 0x01, FLAG_FILE = 0x02, FLAG_B64 = 0x10, FLAG_MULTI = 0x20;
const ECC_FLAGS = { none: 0x00, light: 0x04, medium: 0x08 };
const ECC_IDS = { none: 0, light: 1, medium: 2 };
const ECC_META = {
  none:   { id: 'none',   label: '仅检错',   flag: ECC_FLAGS.none },
  light:  { id: 'light',  label: '轻度纠错', flag: ECC_FLAGS.light },
  medium: { id: 'medium', label: '中度纠错', flag: ECC_FLAGS.medium },
};
const META_MAGIC = 0x2b;       // 6-bit 0b101011 (32字 + 校准行)
const META_MAGIC_64 = 0x2c;    // 6-bit 0b101100 (64字 + 校准行)
const META_MAGIC_NC = 0x2d;    // 6-bit 0b101101 (32字 + 无校准行)
const META_MAGIC_64_NC = 0x2e; // 6-bit 0b101110 (64字 + 无校准行)
const B32_ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const B64_ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ=(+^e)%t\\*q$f&#~pm!/@[]byd<>aurn';
const CHARSETS = {
  b32: { id: 'b32', label: "Crockford's Base32 (32字)", alpha: B32_ALPHA, bits: 5, hdrLen: 10, metaMagic: META_MAGIC, metaMagicNc: META_MAGIC_NC },
  b64: { id: 'b64', label: '高辨识 64 字 (含小写+符号)', alpha: B64_ALPHA, bits: 6, hdrLen: 8, metaMagic: META_MAGIC_64, metaMagicNc: META_MAGIC_64_NC },
};
const CW = 9, CH = 11; // 7x9 点阵字形 + 四周 1 逻辑像素留白

// 超高辨识度 7×9 点阵字体（最小成对汉明距离 7/63px）
const FONT_7X9 = {
  '0': ['.#####.','##...##','##..###','##.###.','###.###','.###.##','###..##','##...##','.#####.'],
  '1': ['..###..','.####..','##.##..','...##..','...##..','...##..','...##..','...##..','#######'],
  '2': ['.#####.','##...##','.....##','....##.','..###..','.##....','##.....','##...##','#######'],
  '3': ['#######','....##.','...##..','..####.','.....##','.....##','##...##','##...##','.#####.'],
  '4': ['....##.','...###.','..####.','.##.##.','##..##.','#######','....##.','....##.','....##.'],
  '5': ['#######','##.....','##.....','######.','.....##','.....##','.....##','##...##','.#####.'],
  '6': ['..####.','.##....','##.....','######.','##...##','##...##','##...##','##...##','.#####.'],
  '7': ['#######','##...##','.....##','....##.','...##..','..##...','..##...','..##...','..##...'],
  '8': ['.#####.','##...##','##...##','.##.##.','..###..','.##.##.','##...##','##...##','.#####.'],
  '9': ['.#####.','##...##','##...##','##...##','.######','.....##','.....##','....##.','.####..'],
  'A': ['..###..','.##.##.','##...##','##...##','#######','##...##','##...##','##...##','##...##'],
  'B': ['######.','##...##','##...##','######.','##...##','##...##','##...##','##...##','######.'],
  'C': ['.######','##.....','##.....','##.....','##.....','##.....','##.....','##.....','.######'],
  'D': ['#####..','##..##.','##...##','##...##','##...##','##...##','##...##','##..##.','#####..'],
  'E': ['#######','##.....','##.....','##.....','#####..','##.....','##.....','#######','#######'],
  'F': ['#######','##.....','##.....','##.....','######.','##.....','##.....','##.....','##.....'],
  'G': ['.######','##.....','##.....','##.....','##..###','##...##','##...##','##...##','.#####.'],
  'H': ['##...##','##...##','##...##','##...##','#######','##...##','##...##','##...##','##...##'],
  'J': ['...####','.....##','.....##','.....##','.....##','##...##','##...##','##...##','.#####.'],
  'K': ['##...##','##..##.','##.##..','####...','###....','####...','##.##..','##..##.','##...##'],
  'M': ['###.###','#######','##.#.##','##.#.##','##.#.##','##...##','##...##','##...##','##...##'],
  'N': ['##...##','###..##','####.##','##.####','##..###','##...##','##...##','##...##','##...##'],
  'P': ['######.','##...##','##...##','##...##','######.','##.....','##.....','##.....','##.....'],
  'Q': ['.#####.','##...##','##...##','##...##','##...##','##.#.##','##..##.','.####.#','.....##'],
  'R': ['######.','##...##','##...##','##...##','######.','##.##..','##..##.','##...##','##...##'],
  'S': ['.#####.','##...##','##.....','.##....','..###..','....##.','.....##','##...##','.#####.'],
  'T': ['#######','#######','...##..','...##..','...##..','...##..','...##..','...##..','...##..'],
  'V': ['##...##','##...##','##...##','##...##','##...##','.##.##.','.##.##.','..###..','...#...'],
  'W': ['##...##','##...##','##...##','##...##','##.#.##','##.#.##','#######','###.###','##...##'],
  'X': ['##...##','##...##','.##.##.','..###..','...#...','..###..','.##.##.','##...##','##...##'],
  'Y': ['##...##','##...##','##...##','.##.##.','..###..','...##..','...##..','...##..','...##..'],
  'Z': ['#######','.....##','....##.','...##..','..##...','.##....','##.....','##.....','#######'],
  // 以下为 64 字符模式扩展字形（13 个易辨小写 + 19 个高对比符号，全集最小汉明距离 7/63px）
  'a': ['.......','.......','.#####.','.....##','.######','##...##','##...##','##..###','.###.##'],
  'b': ['##.....','##.....','######.','##...##','##...##','##...##','##...##','##...##','######.'],
  'd': ['.....##','.....##','.######','##...##','##...##','##...##','##...##','##...##','.######'],
  'e': ['.......','.......','.#####.','##...##','#######','##.....','##.....','##...##','.#####.'],
  'f': ['..####.','.##..##','.##....','######.','.##....','.##....','.##....','.##....','.##....'],
  'm': ['.......','.......','##.#.#.','#######','##.#.##','##.#.##','##...##','##...##','##...##'],
  'n': ['.......','.......','######.','##...##','##...##','##...##','##...##','##...##','##...##'],
  'p': ['.......','.......','######.','##...##','##...##','######.','##.....','##.....','##.....'],
  'q': ['.......','.......','.######','##...##','##...##','.######','.....##','.....##','.....##'],
  'r': ['.......','.......','##.###.','###..##','##.....','##.....','##.....','##.....','##.....'],
  't': ['..##...','..##...','######.','..##...','..##...','..##...','..##...','..##.##','...###.'],
  'u': ['.......','.......','##...##','##...##','##...##','##...##','##...##','##..###','.###.##'],
  'y': ['.......','.......','##...##','##...##','##...##','.######','.....##','##...##','.#####.'],
  '=': ['.......','#######','#######','.......','.......','.......','#######','#######','.......'],
  '(': ['...###.','..###..','.##....','.##....','.##....','.##....','.##....','..###..','...###.'],
  '+': ['.......','...#...','...#...','..###..','#######','..###..','...#...','...#...','.......'],
  '^': ['...#...','..###..','.##.##.','##...##','##...##','.......','.......','.......','.......'],
  ')': ['.###...','..###..','....##.','....##.','....##.','....##.','....##.','..###..','.###...'],
  '%': ['###..##','###.##.','...##..','..##...','..##...','.##..##','##..###','##..###','.......'],
  '\\':['##.....','.##....','.##....','..##...','...##..','....##.','....##.','.....##','.....##'],
  '*': ['...#...','##.#.##','.#####.','..###..','.#####.','##.#.##','...#...','.......','.......'],
  '$': ['..###..','.######','##.###.','.#####.','..###..','.#####.','###..##','######.','..###..'],
  '&': ['.####..','##..##.','##..##.','.####..','##.##.#','##..###','##...##','##..###','.###.##'],
  '#': ['.##.##.','.##.##.','#######','.##.##.','.##.##.','#######','.##.##.','.##.##.','.......'],
  '~': ['.......','.##..#.','####.##','####.##','#..###.','.......','.......','.......','.......'],
  '!': ['..###..','..###..','..###..','..###..','..###..','..###..','.......','..###..','..###..'],
  '/': ['.....##','....##.','....##.','...##..','..##...','.##....','.##....','##.....','##.....'],
  '@': ['.#####.','##...##','##.###.','##.#.##','##.####','##.#...','##.....','##...##','.#####.'],
  '[': ['.#####.','.###...','.###...','.###...','.###...','.###...','.###...','.###...','.#####.'],
  ']': ['.#####.','...###.','...###.','...###.','...###.','...###.','...###.','...###.','.#####.'],
  '<': ['....##.','...##..','..##...','.##....','##.....','.##....','..##...','...##..','....##.'],
  '>': ['.##....','..##...','...##..','....##.','.....##','....##.','...##..','..##...','.##....'],
};

// === CRC32 & CRC8 ===
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function crc8(bytes) {
  let c = 0;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c & 0x80) ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return c;
}

// === GF(32) / GF(64) + Reed-Solomon 字符级交织编码 ===
function createRS(fieldBits, prim, nsym) {
  const fieldSize = 1 << fieldBits, fieldMax = fieldSize - 1, maxData = fieldMax - nsym;
  const EXP = new Uint8Array(fieldMax * 2), LOG = new Uint8Array(fieldSize);
  let x = 1;
  for (let i = 0; i < fieldMax; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & fieldSize) x ^= prim; }
  for (let i = fieldMax; i < fieldMax * 2; i++) EXP[i] = EXP[i - fieldMax];
  const mul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
  function polyMul(p, q) {
    const r = new Uint8Array(p.length + q.length - 1);
    for (let j = 0; j < q.length; j++) if (q[j]) for (let i = 0; i < p.length; i++) if (p[i]) r[i + j] ^= mul(p[i], q[j]);
    return r;
  }
  let GEN = new Uint8Array([1]);
  for (let i = 0; i < nsym; i++) GEN = polyMul(GEN, new Uint8Array([1, EXP[i]]));
  function encodeBlock(data) {
    const out = new Uint8Array(data.length + nsym);
    out.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const c = out[i];
      if (c) for (let j = 1; j < GEN.length; j++) out[i + j] ^= mul(GEN[j], c);
    }
    out.set(data, 0);
    return out;
  }
  function encodeInterleaved(syms) {
    if (!syms.length) return new Uint8Array(0);
    const blocks = [];
    let total = 0;
    for (let off = 0; off < syms.length; off += maxData) {
      const b = encodeBlock(syms.subarray(off, Math.min(syms.length, off + maxData)));
      blocks.push(b); total += b.length;
    }
    const out = new Uint8Array(total);
    const maxLen = blocks[0].length;
    let k = 0;
    for (let j = 0; j < maxLen; j++) for (let i = 0; i < blocks.length; i++) if (j < blocks[i].length) out[k++] = blocks[i][j];
    return out;
  }
  return { maxData, nsym, fieldMax, maxFix: nsym >> 1, spec: `RS(${fieldMax},${maxData})`, encodeInterleaved };
}
const RS_MODES = {
  b32: { light: createRS(5, 0x25, 4), medium: createRS(5, 0x25, 6) },
  b64: { light: createRS(6, 0x43, 8), medium: createRS(6, 0x43, 12) },
};

function bytesToSymbols(bytes, bits) {
  const mask = (1 << bits) - 1;
  const symLen = Math.ceil((bytes.length * 8) / bits);
  const syms = new Uint8Array(symLen);
  let acc = 0, accBits = 0, si = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i]; accBits += 8;
    while (accBits >= bits) { accBits -= bits; syms[si++] = (acc >> accBits) & mask; }
  }
  if (accBits > 0) syms[si++] = (acc << (bits - accBits)) & mask;
  return syms;
}

function buildFrame(payload, { compressed, isFile, ecc, charset = 'b32', multi = null }) {
  const isMulti = !!(multi && multi.segTotal >= 2);
  const hdrSz = isMulti ? MULTI_HDR_SIZE : HDR_SIZE;
  const hdr = new Uint8Array(hdrSz);
  const hv = new DataView(hdr.buffer);
  hdr[0] = MAGIC_0; hdr[1] = MAGIC_1;
  hdr[2] = (compressed ? FLAG_COMP : 0) | (isFile ? FLAG_FILE : 0) | ECC_FLAGS[ecc] | (charset === 'b64' ? FLAG_B64 : 0) | (isMulti ? FLAG_MULTI : 0);
  hv.setUint32(3, payload.length, false);
  hv.setUint32(7, 0, false);
  if (isMulti) {
    hv.setUint32(11, multi.fileId >>> 0, false);
    hdr[15] = multi.segIndex & 0xff;
    hdr[16] = multi.segTotal & 0xff;
  }
  const crcBuf = new Uint8Array(hdrSz + payload.length);
  crcBuf.set(hdr, 0); crcBuf.set(payload, hdrSz);
  hv.setUint32(7, crc32(crcBuf), false);
  const frame = new Uint8Array(hdrSz + payload.length);
  frame.set(hdr, 0); frame.set(payload, hdrSz);
  return frame;
}

function maxRawSymsForWire(maxWire, rs) {
  if (!rs) return maxWire;
  const fullBlocks = Math.floor(maxWire / rs.fieldMax);
  const rem = maxWire % rs.fieldMax;
  return fullBlocks * rs.maxData + (rem > rs.nsym ? rem - rs.nsym : 0);
}

function buildMetaBits(cols, dataRows, wireSymLen, ecc, charset = 'b32', useCal = true) {
  // 40-bit payload + 8-bit CRC8 = 48 bits
  const cs = CHARSETS[charset] || CHARSETS.b32;
  const magic = useCal ? cs.metaMagic : cs.metaMagicNc;
  const b = new Uint8Array(5);
  b[0] = (magic << 2) | ((cols >> 6) & 0x03);
  b[1] = ((cols & 0x3f) << 2) | ((dataRows >> 6) & 0x03);
  b[2] = ((dataRows & 0x3f) << 2) | ((wireSymLen >> 14) & 0x03);
  b[3] = (wireSymLen >> 6) & 0xff;
  b[4] = ((wireSymLen & 0x3f) << 2) | (ECC_IDS[ecc] & 0x03);
  const c = crc8(b);
  const bits = new Uint8Array(48);
  for (let i = 0; i < 40; i++) bits[i] = (b[i >> 3] >> (7 - (i & 7))) & 1;
  for (let i = 0; i < 8; i++) bits[40 + i] = (c >> (7 - i)) & 1;
  return bits;
}
function metaBitsToSymbols(bits, symBits) {
  const len = Math.ceil(bits.length / symBits), out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    let v = 0;
    for (let k = 0; k < symBits; k++) {
      const bi = i * symBits + k;
      v = (v << 1) | (bi < bits.length ? bits[bi] : 0);
    }
    out[i] = v;
  }
  return out;
}

function pickCols(wireSymLen, colsCfg) {
  if (colsCfg !== 'auto' && colsCfg) {
    const c = Math.max(32, Math.min(255, Math.floor(Number(colsCfg) || 64)));
    return c;
  }
  // 目标宽高比 ≈ 1.75:1（贴近 16:9 宽屏），最小 32 列
  const targetRatio = 1.75;
  const est = Math.ceil(Math.sqrt((wireSymLen * CH * targetRatio) / CW));
  const clamped = Math.max(32, Math.min(255, est));
  // 尽量向上靠齐到 32 的倍数附近以充分利用校准行多副本平均？保持紧致更省面积
  return clamped;
}

// === PNG 渲染（纯 JS + zlib，8-bit 灰度 -> RGB 无损 PNG） ===
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function renderMatrixPNG(syms, cols, dataRows, ecc, scale, charset = 'b32', headerStyle = 'bar', useCal = true, borderStyle = 'black') {
  const cs = CHARSETS[charset] || CHARSETS.b32;
  const alpha = cs.alpha, alphaLen = alpha.length;
  const isTextHdr = headerStyle === 'text';
  const calRows = useCal ? Math.ceil(alphaLen / cols) : 0;
  const s = Math.max(1, Math.min(6, Math.floor(Number(scale) || 2)));
  const Q = 4 * s;         // 外白安静区
  const B = borderStyle === 'none' ? 0 : (borderStyle === 'gray' ? 1 : (isTextHdr ? 2 * s : 3 * s)); // 外框厚度
  const metaH = isTextHdr ? 0 : 2;     // 条码头固定 2px 高
  const sepH = isTextHdr ? 0 : 2;      // 细分隔线固定 2px 高
  const innerW = cols * CW * s;
  const totalRows = calRows + dataRows;
  const gridH = totalRows * CH * s;
  const pw = Q + B + innerW + B + Q;
  const ph = Q + B + metaH + sepH + gridH + B + Q;

  // 8-bit 灰度缓冲区（255 = 白，0 = 黑，161 ≈ #94a3b8）
  const img = Buffer.alloc(pw * ph, 255);
  const fillRect = (x, y, w, h, val) => {
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(pw, x + w), y1 = Math.min(ph, y + h);
    for (let yy = y0; yy < y1; yy++) img.fill(val, yy * pw + x0, yy * pw + x1);
  };

  // 外框（black=0 / gray=161 / none=不绘制）
  const bx = Q, by = Q, bw = B + innerW + B, bh = ph - Q * 2;
  if (B > 0) {
    const bv = borderStyle === 'gray' ? 161 : 0;
    fillRect(bx, by, bw, B, bv);
    fillRect(bx, by + bh - B, bw, B, bv);
    fillRect(bx, by, B, bh, bv);
    fillRect(bx + bw - B, by, B, bh, bv);
  }

  const ix0 = bx + B, iy0 = by + B;
  const metaBits = buildMetaBits(cols, dataRows, syms.length, ecc, cs.id, useCal);
  let gridY0 = iy0;
  if (!isTextHdr) {
    // 50 等宽块元信息行：[0] 白护边 + [1..48] 元数据 + [49] 白护边
    for (let i = 0; i < 48; i++) {
      if (metaBits[i]) {
        const sx = ix0 + Math.round(((i + 1) * innerW) / 50);
        const ex = ix0 + Math.round(((i + 2) * innerW) / 50);
        fillRect(sx, iy0, ex - sx, metaH, 0);
      }
    }
    const sepY = iy0 + metaH;
    fillRect(ix0, sepY, innerW, sepH, 0);
    gridY0 = sepY + sepH;
  }

  const drawGlyph = (sym, r, c) => {
    const glyph = FONT_7X9[alpha[sym]];
    const gx = ix0 + (c * CW + 1) * s;
    const gy = gridY0 + (r * CH + 1) * s;
    for (let py = 0; py < 9; py++) {
      const rowStr = glyph[py];
      for (let px = 0; px < 7; px++) {
        if (rowStr[px] === '#') fillRect(gx + px * s, gy + py * s, s, s, 0);
      }
    }
  };

  // 可选顶部校准行
  let calCopies = 0;
  if (useCal) {
    if (cols >= alphaLen) {
      calCopies = Math.floor(cols / alphaLen);
      for (let copy = 0; copy < calCopies; copy++) {
        for (let sym = 0; sym < alphaLen; sym++) drawGlyph(sym, 0, copy * alphaLen + sym);
      }
    } else {
      calCopies = 1;
      for (let sym = 0; sym < alphaLen; sym++) drawGlyph(sym, Math.floor(sym / cols), sym % cols);
    }
  }

  // 数据字符（纯文本头模式在开头拼入 10/8 字符元信息）
  const hdrSyms = isTextHdr ? metaBitsToSymbols(metaBits, cs.bits) : new Uint8Array(0);
  const stream = isTextHdr ? new Uint8Array(hdrSyms.length + syms.length) : syms;
  if (isTextHdr) { stream.set(hdrSyms, 0); stream.set(syms, hdrSyms.length); }
  for (let k = 0; k < stream.length; k++) {
    drawGlyph(stream[k], calRows + Math.floor(k / cols), k % cols);
  }

  // 打包为 8-bit 灰度 PNG (color type = 0)
  const stride = 1 + pw;
  const raw = Buffer.alloc(ph * stride);
  for (let y = 0; y < ph; y++) {
    raw[y * stride] = 0;
    img.copy(raw, y * stride + 1, y * pw, (y + 1) * pw);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(pw, 0); ihdr.writeUInt32BE(ph, 4);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 6 });
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  return { png, pw, ph, calCopies, calRows };
}

function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function resolveOutPath(outCfg, autoName) {
  if (!outCfg) return path.join(process.cwd(), autoName);
  const resolved = path.resolve(outCfg);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return path.join(resolved, autoName);
  if (!path.extname(resolved)) { fs.mkdirSync(resolved, { recursive: true }); return path.join(resolved, autoName); }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

function main() {
  const args = process.argv.slice(2);
  let inputArg = '', outOverride = '', textArg = null, charsetOpt = String(CFG.charset || 'b32').toLowerCase(), headerOpt = String(CFG.header || 'bar').toLowerCase(), borderOpt = String(CFG.border || 'black').toLowerCase(), calOpt = CFG.cal !== false, eccOpt = CFG.ecc, colsOpt = CFG.cols, maxRowsOpt = Math.max(0, Math.floor(Number(CFG.maxRows) || 0)), scaleOpt = CFG.scale;
  let compOpt = !!CFG.compress, exportTxtOpt = CFG.exportTxt !== false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '-o' || a === '--out') && args[i + 1]) outOverride = args[++i];
    else if ((a === '-t' || a === '--text') && i + 1 < args.length) textArg = args[++i];
    else if (a === '--charset' && args[i + 1]) charsetOpt = args[++i].toLowerCase();
    else if (a === '--header' && args[i + 1]) headerOpt = args[++i].toLowerCase();
    else if (a === '--border' && args[i + 1]) borderOpt = args[++i].toLowerCase();
    else if (a === '--no-cal') calOpt = false;
    else if (a === '--ecc' && args[i + 1]) eccOpt = args[++i].toLowerCase();
    else if (a === '--cols' && args[i + 1]) colsOpt = args[++i];
    else if (a === '--max-rows' && args[i + 1]) maxRowsOpt = Math.max(0, Math.floor(Number(args[++i]) || 0));
    else if (a === '--scale' && args[i + 1]) scaleOpt = Number(args[++i]);
    else if (a === '--no-comp') compOpt = false;
    else if (a === '--no-txt') exportTxtOpt = false;
    else if (a === '-h' || a === '--help') {
      console.log('用法:');
      console.log('  编码文件: node server.js <文件路径> [-o <输出PNG路径>]');
      console.log('  编码文本: node server.js -t "<文本内容>" [-o <输出PNG路径>]');
      console.log('可选参数: --charset b32|b64   --header bar|text   --border black|gray|none   --no-cal   --ecc none|light|medium   --cols auto|<32..255>   --max-rows <N>   --scale 1|2|3   --no-comp   --no-txt');
      process.exit(0);
    } else if (!inputArg) inputArg = a;
  }

  if (!CHARSETS[charsetOpt]) { console.error(`错误: charset 必须是 b32 / b64，当前为 ${charsetOpt}`); process.exit(1); }
  if (headerOpt !== 'bar' && headerOpt !== 'text') { console.error(`错误: header 必须是 bar / text，当前为 ${headerOpt}`); process.exit(1); }
  if (borderOpt !== 'black' && borderOpt !== 'gray' && borderOpt !== 'none') { console.error(`错误: border 必须是 black / gray / none，当前为 ${borderOpt}`); process.exit(1); }
  if (!ECC_META[eccOpt]) { console.error(`错误: ecc 必须是 none / light / medium，当前为 ${eccOpt}`); process.exit(1); }
  const cs = CHARSETS[charsetOpt];

  let rawBytes, isFile = false, baseName = 'text', labelName = '直接文本输入';
  if (textArg !== null) rawBytes = Buffer.from(textArg, 'utf8');
  else if (inputArg === '-') { rawBytes = fs.readFileSync(0); labelName = '标准输入 (stdin)'; }
  else if (inputArg) {
    const inputPath = path.resolve(inputArg);
    if (!fs.existsSync(inputPath) || !fs.statSync(inputPath).isFile()) {
      console.error(`错误: 文件不存在 -> ${inputPath}`);
      console.error('提示: 如需直接编码文本，请使用: node server.js -t "<文本内容>"');
      process.exit(1);
    }
    isFile = true; baseName = path.basename(inputPath); labelName = baseName;
    rawBytes = fs.readFileSync(inputPath);
  } else {
    console.log('用法: node server.js <文件路径> | -t "<文本>"');
    process.exit(1);
  }

  let packed;
  if (isFile) {
    const nb = Buffer.from(baseName, 'utf8');
    if (nb.length > 65535) { console.error('错误: 文件名过长'); process.exit(1); }
    packed = new Uint8Array(2 + nb.length + rawBytes.length);
    new DataView(packed.buffer).setUint16(0, nb.length, false);
    packed.set(nb, 2); packed.set(rawBytes, 2 + nb.length);
  } else {
    packed = new Uint8Array(rawBytes);
  }

  let payload = packed, compressed = false;
  if (compOpt) {
    const comp = zlib.deflateRawSync(packed, { level: 9 });
    if (comp.length < packed.length) { payload = new Uint8Array(comp); compressed = true; }
  }

  const rs = eccOpt !== 'none' ? RS_MODES[cs.id][eccOpt] : null;
  const hdrLen = headerOpt === 'text' ? cs.hdrLen : 0;
  const singleFrame = buildFrame(payload, { compressed, isFile, ecc: eccOpt, charset: cs.id });
  const singleRaw = bytesToSymbols(singleFrame, cs.bits);
  const singleWire = rs ? rs.encodeInterleaved(singleRaw) : singleRaw;
  const singleCols = pickCols(singleWire.length + hdrLen, colsOpt);
  const singleRows = Math.ceil((hdrLen + singleWire.length) / singleCols);
  const needSplit = singleWire.length > 65025 || singleRows > 255 || (maxRowsOpt > 0 && singleRows > maxRowsOpt);

  let pages;
  if (!needSplit) {
    pages = [{ wireSyms: singleWire, cols: singleCols, dataRows: singleRows }];
  } else {
    const pageCols = pickCols(Math.min(singleWire.length + hdrLen, 65025), colsOpt);
    const maxDataRows = Math.max(1, Math.min(255, maxRowsOpt > 0 ? maxRowsOpt : 255));
    const maxWire = Math.max(1, Math.min(65025, maxDataRows * pageCols) - hdrLen);
    const maxSegBytes = Math.floor((maxRawSymsForWire(maxWire, rs) * cs.bits) / 8) - MULTI_HDR_SIZE;
    if (maxSegBytes < 16) {
      console.error('错误: --max-rows 太小，无法容纳多帧头与纠错码');
      process.exit(1);
    }
    const segTotal = Math.ceil(payload.length / maxSegBytes);
    if (segTotal > 255) {
      console.error(`错误: 需要 ${segTotal} 帧（上限 255），请增大 --cols / --max-rows 或换用喷泉码`);
      process.exit(1);
    }
    const fileId = crc32(payload);
    pages = [];
    for (let i = 0; i < segTotal; i++) {
      const seg = payload.subarray(i * maxSegBytes, Math.min(payload.length, (i + 1) * maxSegBytes));
      const f = buildFrame(seg, { compressed, isFile, ecc: eccOpt, charset: cs.id, multi: { fileId, segIndex: i, segTotal } });
      const rawS = bytesToSymbols(f, cs.bits);
      const wireS = rs ? rs.encodeInterleaved(rawS) : rawS;
      const dRows = Math.ceil((hdrLen + wireS.length) / pageCols);
      pages.push({ wireSyms: wireS, cols: pageCols, dataRows: dRows });
    }
  }

  const ratio = rawBytes.length > 0 ? ` (${((payload.length / rawBytes.length) * 100).toFixed(1)}%)` : '';
  const calDesc = (cCopies, cRows) => calOpt ? `顶部 ${cCopies} 组校准${cRows > 1 ? ` / ${cRows} 行` : ''}` : '无校准行（内置字模+自校准）';
  console.log('生成成功:');
  console.log(`  输入来源: ${labelName} (${fmtBytes(rawBytes.length)})`);
  console.log(`  载荷大小: ${fmtBytes(payload.length)} (${compressed ? 'deflate-raw 压缩' + ratio : '未压缩'})`);
  const borderDesc = borderOpt === 'none' ? '无框' : (borderOpt === 'gray' ? '1px浅灰框' : '黑框');
  console.log(`  编码参数: ${cs.label} · ${headerOpt === 'text' ? '纯文本头' : '条码头'} · ${borderDesc} · ${ECC_META[eccOpt].label}${rs ? ' · ' + rs.spec : ''}${pages.length > 1 ? ` · 共 ${pages.length} 帧分段` : ''}`);

  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i];
    const { png, pw, ph, calCopies, calRows } = renderMatrixPNG(pg.wireSyms, pg.cols, pg.dataRows, eccOpt, scaleOpt, cs.id, headerOpt, calOpt, borderOpt);
    let outPath;
    if (pages.length === 1) {
      const autoName = CFG.includeSpecInName ? `${baseName}.${cs.id}.${eccOpt}.${pg.cols}x${pg.dataRows}_ch.png` : `${baseName}_ch.png`;
      outPath = resolveOutPath(outOverride || CFG.output || '', autoName);
    } else if (outOverride && path.extname(outOverride)) {
      const dir = path.dirname(path.resolve(outOverride));
      const ext = path.extname(outOverride);
      const stem = path.basename(outOverride, ext);
      fs.mkdirSync(dir, { recursive: true });
      outPath = path.join(dir, `${stem}_p${i + 1}${ext}`);
    } else {
      const autoName = CFG.includeSpecInName ? `${baseName}.${cs.id}.${eccOpt}_p${i + 1}.png` : `${baseName}_p${i + 1}.png`;
      outPath = resolveOutPath(outOverride || CFG.output || '', autoName);
    }
    fs.writeFileSync(outPath, png);
    let txtNote = '';
    if (exportTxtOpt) {
      const txtName = pages.length === 1
        ? (CFG.includeSpecInName ? `${baseName}.${cs.id}.${eccOpt}_ch.txt` : `${baseName}_ch.txt`)
        : `${baseName}_p${i + 1}.txt`;
      const txtPath = path.join(path.dirname(outPath), txtName);
      const str = Array.from(pg.wireSyms, v => cs.alpha[v]).join('');
      const lines = [];
      for (let k = 0; k < str.length; k += pg.cols) lines.push(str.slice(k, k + pg.cols));
      fs.writeFileSync(txtPath, lines.join('\n'), 'utf8');
      txtNote = ` | TXT: ${txtPath}`;
    }
    const pTag = pages.length > 1 ? `[${i + 1}/${pages.length}] ` : '';
    console.log(`  ${pTag}${pg.cols}×${pg.dataRows} (${pg.wireSyms.length.toLocaleString()}字 · ${calDesc(calCopies, calRows)}) · ${pw}×${ph}px -> ${outPath} (${fmtBytes(png.length)})${txtNote}`);
  }
}

main();
