#!/usr/bin/env node
'use strict';

// 单帧宽屏矩阵离线编码 CLI（零依赖，与 matrix-tool.html 协议 100% 一致）
// 用法：node server.js <文件路径> [-o <输出PNG路径>]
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
  palette: 16,
  rs: true,
  spec: 'auto',
  cell: 0,
  viewportWidth: 1900,
  viewportHeight: 900,
  compress: true,
  output: '',
  includeSpecInName: false,
  ...userCfg,
};

// === 协议常量（与 matrix-tool.html 保持完全一致） ===
const MAGIC_0 = 0x4d, MAGIC_1 = 0x58, HDR_SIZE = 11;
const FLAG_COMP = 0x01, FLAG_RS = 0x02;
const FLAG_PAL_8 = 0x00, FLAG_PAL_16 = 0x04, FLAG_PAL_64 = 0x08;
const RS_NSYM = 32, RS_DATA = 223;

const PAL_8 = [
  [0,0,0],[0,0,255],[0,255,0],[0,255,255],[255,0,0],[255,0,255],[255,255,0],[255,255,255],
];
const PAL_16 = [
  [0,0,0],[0,0,170],[0,170,0],[0,170,170],[170,0,0],[170,0,170],[170,170,0],[170,170,170],
  [85,85,85],[85,85,255],[85,255,85],[85,255,255],[255,85,85],[255,85,255],[255,255,85],[255,255,255],
];
const PAL_64 = [];
for (const r of [0,85,170,255]) for (const g of [0,85,170,255]) for (const b of [0,85,170,255]) PAL_64.push([r,g,b]);

const PAL_MODES = {
  8:  { id: 8,  bits: 3, flag: FLAG_PAL_8,  colors: PAL_8,  calRows: 2, label: '8 色' },
  16: { id: 16, bits: 4, flag: FLAG_PAL_16, colors: PAL_16, calRows: 2, label: '16 色' },
  64: { id: 64, bits: 6, flag: FLAG_PAL_64, colors: PAL_64, calRows: 4, label: '64 色' },
};

const SPECS = [
  { key: '140x68',  cols: 140, rows: 68  },
  { key: '244x116', cols: 244, rows: 116 },
  { key: '364x172', cols: 364, rows: 172 },
  { key: '460x215', cols: 460, rows: 215 },
  { key: '604x283', cols: 604, rows: 283 },
].map(s => ({ ...s, dataCols: s.cols - 4, quiet: 2 }));

function specMetrics(spec, pal) {
  const dataStartRow = 2 + pal.calRows + 1;
  const dataRows = spec.rows - dataStartRow - 2;
  const maxCells = spec.dataCols * dataRows;
  if (pal.id === 8) {
    const maxBytes = Math.floor((maxCells * pal.bits) / 8);
    return { dataCols: spec.dataCols, dataRows, dataStartRow, maxCells, hdrCells: 0, maxBytes, maxPayloadWire: maxBytes - HDR_SIZE };
  }
  const hdrCells = HDR_SIZE * 8; // 88 格纯黑白帧头
  const maxPayloadWire = Math.floor(((maxCells - hdrCells) * pal.bits) / 8);
  return { dataCols: spec.dataCols, dataRows, dataStartRow, maxCells, hdrCells, maxBytes: HDR_SIZE + maxPayloadWire, maxPayloadWire };
}

function maxPayloadForSpec(spec, useRS, pal) {
  const avail = specMetrics(spec, pal).maxPayloadWire;
  if (!useRS) return avail;
  const full = Math.floor(avail / 255);
  const rem = avail - full * 255;
  return full * RS_DATA + (rem > RS_NSYM ? rem - RS_NSYM : 0);
}

// === CRC32 ===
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

// === GF(2^8) + RS(255,223) 块交织编码 ===
const GF_EXP = new Uint8Array(512), GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x; GF_LOG[x] = i;
    x <<= 1; if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();
const gfMul = (a, b) => (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
function polyMul(p, q) {
  const r = new Uint8Array(p.length + q.length - 1);
  for (let j = 0; j < q.length; j++) if (q[j]) {
    for (let i = 0; i < p.length; i++) if (p[i]) r[i + j] ^= gfMul(p[i], q[j]);
  }
  return r;
}
const RS_GEN = (() => {
  let g = new Uint8Array([1]);
  for (let i = 0; i < RS_NSYM; i++) g = polyMul(g, new Uint8Array([1, GF_EXP[i]]));
  return g;
})();
function rsEncodeBlock(data) {
  const out = new Uint8Array(data.length + RS_NSYM);
  out.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = out[i];
    if (coef) for (let j = 1; j < RS_GEN.length; j++) out[i + j] ^= gfMul(RS_GEN[j], coef);
  }
  out.set(data, 0);
  return out;
}
function rsEncodeInterleaved(payload) {
  if (payload.length === 0) return new Uint8Array(0);
  const blocks = [];
  let total = 0;
  for (let off = 0; off < payload.length; off += RS_DATA) {
    const b = rsEncodeBlock(payload.subarray(off, Math.min(payload.length, off + RS_DATA)));
    blocks.push(b); total += b.length;
  }
  const out = new Uint8Array(total);
  const maxLen = blocks[0].length;
  let k = 0;
  for (let j = 0; j < maxLen; j++) {
    for (let i = 0; i < blocks.length; i++) {
      if (j < blocks[i].length) out[k++] = blocks[i][j];
    }
  }
  return out;
}

// === 位打包 ===
function bytesToSymbols(bytes, bits) {
  if (bits === 4) {
    const syms = new Uint8Array(bytes.length * 2);
    for (let i = 0, j = 0; i < bytes.length; i++, j += 2) {
      syms[j] = (bytes[i] >> 4) & 0x0f; syms[j + 1] = bytes[i] & 0x0f;
    }
    return syms;
  }
  const padded = Math.ceil(bytes.length / 3) * 3;
  if (bits === 6) {
    const syms = new Uint8Array((padded / 3) * 4);
    for (let i = 0, j = 0; i < padded; i += 3, j += 4) {
      const b0 = i < bytes.length ? bytes[i] : 0;
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      const val = (b0 << 16) | (b1 << 8) | b2;
      syms[j] = (val >> 18) & 63; syms[j + 1] = (val >> 12) & 63; syms[j + 2] = (val >> 6) & 63; syms[j + 3] = val & 63;
    }
    return syms;
  }
  const syms = new Uint8Array((padded / 3) * 8);
  for (let i = 0, j = 0; i < padded; i += 3, j += 8) {
    const b0 = i < bytes.length ? bytes[i] : 0;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const val = (b0 << 16) | (b1 << 8) | b2;
    syms[j] = (val >> 21) & 7; syms[j + 1] = (val >> 18) & 7; syms[j + 2] = (val >> 15) & 7; syms[j + 3] = (val >> 12) & 7;
    syms[j + 4] = (val >> 9) & 7; syms[j + 5] = (val >> 6) & 7; syms[j + 6] = (val >> 3) & 7; syms[j + 7] = val & 7;
  }
  return syms;
}

function buildFrame(payload, compressed, useRS, pal) {
  const hdr = new Uint8Array(HDR_SIZE);
  const hv = new DataView(hdr.buffer);
  hdr[0] = MAGIC_0; hdr[1] = MAGIC_1;
  hdr[2] = (compressed ? FLAG_COMP : 0) | (useRS ? FLAG_RS : 0) | pal.flag;
  hv.setUint32(3, payload.length, false);
  hv.setUint32(7, 0, false);
  const crcBuf = new Uint8Array(HDR_SIZE + payload.length);
  crcBuf.set(hdr, 0); crcBuf.set(payload, HDR_SIZE);
  hv.setUint32(7, crc32(crcBuf), false);
  const wirePayload = useRS ? rsEncodeInterleaved(payload) : payload;
  const frame = new Uint8Array(HDR_SIZE + wirePayload.length);
  frame.set(hdr, 0); frame.set(wirePayload, HDR_SIZE);
  return frame;
}

// === 矩阵网格渲染 -> 无损 RGB PNG 编码（纯 JS + zlib） ===
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodeMatrixPNG(frame, spec, pal, cellCfg, vpW, vpH) {
  const { cols, rows, quiet: q } = spec;
  const { dataCols, dataStartRow, maxCells, hdrCells } = specMetrics(spec, pal);
  const tw = cols + q * 2, th = rows + q * 2;
  const black = pal.colors[0], white = pal.colors[pal.id - 1];
  const grid = new Uint8Array(tw * th);
  grid.fill(pal.id - 1);
  for (let c = 0; c < cols; c++) { grid[q * tw + q + c] = 0; grid[(q + rows - 1) * tw + q + c] = 0; }
  for (let r = 0; r < rows; r++) { grid[(q + r) * tw + q] = 0; grid[(q + r) * tw + q + cols - 1] = 0; }

  if (pal.id === 64) {
    const calW = dataCols / 32;
    for (let ci = 0; ci < 64; ci++) {
      const band = ci < 32 ? 0 : 1, idx = ci & 31;
      const cs = 2 + idx * calW, ce = 2 + (idx + 1) * calW;
      const r0 = 2 + band * 2, r1 = r0 + 2;
      for (let r = r0; r < r1; r++) for (let c = Math.round(cs); c < Math.round(ce); c++) {
        if (c >= 2 && c < cols - 2) grid[(q + r) * tw + q + c] = ci;
      }
    }
  } else {
    const calW = dataCols / pal.id;
    for (let ci = 0; ci < pal.id; ci++) {
      const cs = 2 + ci * calW, ce = 2 + (ci + 1) * calW;
      for (let r = 2; r < 4; r++) for (let c = Math.round(cs); c < Math.round(ce); c++) {
        if (c >= 2 && c < cols - 2) grid[(q + r) * tw + q + c] = ci;
      }
    }
  }

  if (hdrCells > 0) {
    for (let k = 0; k < hdrCells; k++) {
      const bit = (frame[k >> 3] >> (7 - (k & 7))) & 1;
      const r = dataStartRow + ((k / dataCols) | 0), c = 2 + (k % dataCols);
      grid[(q + r) * tw + q + c] = bit ? pal.id - 1 : 0;
    }
    const syms = bytesToSymbols(frame.subarray(HDR_SIZE), pal.bits);
    for (let k = hdrCells; k < maxCells; k++) {
      const sk = k - hdrCells;
      const r = dataStartRow + ((k / dataCols) | 0), c = 2 + (k % dataCols);
      grid[(q + r) * tw + q + c] = sk < syms.length ? syms[sk] : ((r + c) & 1 ? 0 : pal.id - 1);
    }
  } else {
    const syms = bytesToSymbols(frame, pal.bits);
    for (let k = 0; k < maxCells; k++) {
      const r = dataStartRow + ((k / dataCols) | 0), c = 2 + (k % dataCols);
      grid[(q + r) * tw + q + c] = k < syms.length ? syms[k] : ((r + c) & 1 ? 0 : pal.id - 1);
    }
  }

  let pw, ph, cellLabel;
  if (cellCfg === 0) {
    pw = Math.max(200, Math.floor(vpW));
    ph = Math.max(120, Math.floor(vpH));
    cellLabel = `${(pw / tw).toFixed(1)}×${(ph / th).toFixed(1)}px`;
  } else {
    pw = tw * cellCfg; ph = th * cellCfg;
    cellLabel = `${cellCfg}px`;
  }

  // 生成 8-bit RGB 扫描行（filter type = 0，最近邻拉伸与 Canvas imageSmoothingEnabled=false 一致）
  const stride = 1 + pw * 3;
  const raw = Buffer.alloc(ph * stride);
  const xMap = new Uint16Array(pw);
  for (let x = 0; x < pw; x++) xMap[x] = Math.floor((x * tw) / pw);
  for (let y = 0; y < ph; y++) {
    const rowOff = Math.floor((y * th) / ph) * tw;
    let p = y * stride;
    raw[p++] = 0; // filter: None
    for (let x = 0; x < pw; x++) {
      const c = pal.colors[grid[rowOff + xMap[x]]] || (black || white);
      raw[p++] = c[0]; raw[p++] = c[1]; raw[p++] = c[2];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(pw, 0);
  ihdr.writeUInt32BE(ph, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 6 });
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  return { png, pw, ph, cellLabel };
}

function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function main() {
  const args = process.argv.slice(2);
  let inputArg = '', outOverride = '';
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '-o' || args[i] === '--out') && args[i + 1]) {
      outOverride = args[++i];
    } else if (!inputArg) {
      inputArg = args[i];
    }
  }
  if (!inputArg) {
    console.log('用法: node server.js <文件路径> [-o <输出PNG路径>]');
    console.log('配置: 修改同目录 config.js（palette / rs / spec / cell / viewportWidth / viewportHeight / compress / output）');
    process.exit(1);
  }

  const inputPath = path.resolve(inputArg);
  if (!fs.existsSync(inputPath) || !fs.statSync(inputPath).isFile()) {
    console.error(`错误: 文件不存在或不是普通文件 -> ${inputPath}`);
    process.exit(1);
  }

  const pal = PAL_MODES[Number(CFG.palette)];
  if (!pal) {
    console.error(`错误: config.js 中的 palette 必须是 8 / 16 / 64，当前为 ${CFG.palette}`);
    process.exit(1);
  }
  const useRS = !!CFG.rs;
  const cellCfg = Math.max(0, Math.floor(Number(CFG.cell) || 0));
  const vpW = Math.max(200, Math.floor(Number(CFG.viewportWidth) || 1900));
  const vpH = Math.max(120, Math.floor(Number(CFG.viewportHeight) || 900));

  const fileName = path.basename(inputPath);
  const nameBytes = Buffer.from(fileName, 'utf8');
  if (nameBytes.length > 65535) {
    console.error('错误: 文件名过长（UTF-8 超过 65535 字节）');
    process.exit(1);
  }
  const fileBytes = fs.readFileSync(inputPath);
  const packed = Buffer.alloc(2 + nameBytes.length + fileBytes.length);
  packed.writeUInt16BE(nameBytes.length, 0);
  nameBytes.copy(packed, 2);
  fileBytes.copy(packed, 2 + nameBytes.length);

  let payload = new Uint8Array(packed);
  let compressed = false;
  if (CFG.compress) {
    const comp = zlib.deflateRawSync(packed, { level: 9 });
    if (comp.length < packed.length) {
      payload = new Uint8Array(comp);
      compressed = true;
    }
  }

  const frame = buildFrame(payload, compressed, useRS, pal);
  const maxSpec = SPECS[SPECS.length - 1];
  let spec = null;
  if (CFG.spec === 'auto' || !CFG.spec) {
    spec = SPECS.find(s => frame.length <= specMetrics(s, pal).maxBytes) || null;
  } else {
    spec = SPECS.find(s => s.key === CFG.spec) || null;
    if (!spec) {
      console.error(`错误: 未知规格 "${CFG.spec}"，可选: auto | ${SPECS.map(s => s.key).join(' | ')}`);
      process.exit(1);
    }
  }

  const targetSpec = spec || maxSpec;
  if (!spec || frame.length > specMetrics(spec, pal).maxBytes) {
    const cap = maxPayloadForSpec(targetSpec, useRS, pal);
    const maxCap = maxPayloadForSpec(maxSpec, useRS, pal);
    const over = payload.length - cap;
    console.error('超出单帧承载上限:');
    console.error(`  文件:     ${fileName} (${fmtBytes(fileBytes.length)})`);
    console.error(`  载荷:     ${fmtBytes(payload.length)} (${compressed ? '已压缩' : '未压缩'})`);
    console.error(`  当前上限: ${fmtBytes(cap)} (${targetSpec.key} · ${pal.label}${useRS ? ' · RS' : ''})`);
    console.error(`  超出:     +${fmtBytes(over)} (${over.toLocaleString()} B)`);
    console.error(`  最大上限: ${fmtBytes(maxCap)} (${maxSpec.key} · ${pal.label}${useRS ? ' · RS' : ''})`);
    if (payload.length <= maxCap && CFG.spec !== 'auto') {
      console.error('  建议: 将 config.js 中的 spec 改为 "auto" 或 "604x283"');
    } else if (pal.id < 64) {
      console.error('  建议: 可尝试将 config.js 中的 palette 提高到 16 或 64，或使用 ../qr/ 多帧方案');
    }
    process.exit(1);
  }

  const { png, pw, ph, cellLabel } = encodeMatrixPNG(frame, spec, pal, cellCfg, vpW, vpH);

  // 计算输出路径（默认当前工作目录）
  const autoName = CFG.includeSpecInName
    ? `${fileName}.${pal.id}c.${spec.key}${useRS ? '.rs' : ''}_cc.png`
    : `${fileName}_cc.png`;
  const outCfg = outOverride || CFG.output || '';
  let outPath;
  if (!outCfg) {
    outPath = path.join(process.cwd(), autoName);
  } else {
    const resolved = path.resolve(outCfg);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      outPath = path.join(resolved, autoName);
    } else if (!path.extname(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
      outPath = path.join(resolved, autoName);
    } else {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      outPath = resolved;
    }
  }

  fs.writeFileSync(outPath, png);

  const cap = maxPayloadForSpec(spec, useRS, pal);
  const pct = ((payload.length / cap) * 100).toFixed(1);
  const ratio = fileBytes.length > 0 ? ` (${((payload.length / fileBytes.length) * 100).toFixed(0)}%)` : '';
  console.log('生成成功:');
  console.log(`  输入文件: ${fileName} (${fmtBytes(fileBytes.length)})`);
  console.log(`  载荷大小: ${fmtBytes(payload.length)} (${compressed ? 'deflate-raw 压缩' + ratio : '未压缩'})`);
  console.log(`  编码参数: ${spec.key} · ${pal.label} · ${useRS ? 'RS(255,223)' : '无 RS'} · 占用 ${pct}% (${fmtBytes(cap)})`);
  console.log(`  图片尺寸: ${pw}×${ph}px (单格 ${cellLabel})`);
  console.log(`  输出 PNG: ${outPath} (${fmtBytes(png.length)})`);
}

main();
