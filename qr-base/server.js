#!/usr/bin/env node
'use strict';

// OCR 友好文本编码离线 CLI（零依赖，与 base-tool.html 协议 100% 一致）
// 用法：
//   编码文件: node server.js <文件路径> [-o <输出TXT路径>]
//   编码文本: node server.js -t "<文本内容>" [-o <输出TXT路径>]
//   解码校验: node server.js -d <编码文件路径> [-o <输出路径>]
//   从标准输入编码: echo "hello" | node server.js -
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
  encoding: 'base32',
  ecc: 'light',
  compress: true,
  lineWidth: 0,
  groupSize: 0,
  separator: ' ',
  output: '',
  includeSpecInName: false,
  ...userCfg,
};

// === 协议常量（与 base-tool.html 保持完全一致） ===
// 帧头 11B:
//   [0..1] MAGIC (0x51, 0x42 => 'QB')
//   [2]    flags:
//            bit 0    = compressed (deflate-raw)
//            bit 1    = isFile (1: [2B nameLen BE][utf8 filename][fileBytes], 0: raw utf8 text)
//            bit 2..3 = ecc level (0: none, 1: light, 2: medium)
//            bit 4..5 = encoding  (0: base64, 1: base58, 2: base32)
//   [3..6] origPayloadLen (uint32 BE, 纠错前 payload 字节数)
//   [7..10] crc32 (uint32 BE, 对 [hdr(crc置0) + payload] 计算)
const MAGIC_0 = 0x51, MAGIC_1 = 0x42, HDR_SIZE = 11;
const FLAG_COMP = 0x01;
const FLAG_FILE = 0x02;
const ECC_FLAGS = { none: 0x00, light: 0x04, medium: 0x08 };
const ECC_MASK = 0x0c;
const ENC_FLAGS = { base64: 0x00, base58: 0x10, base32: 0x20 };
const ENC_MASK = 0x30;

const ENC_META = {
  base64: { id: 'base64', label: 'Base64', flag: ENC_FLAGS.base64, bits: 6 },
  base58: { id: 'base58', label: 'Base58', flag: ENC_FLAGS.base58, bits: 0 },
  base32: { id: 'base32', label: "Crockford's Base32", flag: ENC_FLAGS.base32, bits: 5 },
};
const ECC_META = {
  none:   { id: 'none',   label: '仅检错',   flag: ECC_FLAGS.none },
  light:  { id: 'light',  label: '轻度纠错', flag: ECC_FLAGS.light },
  medium: { id: 'medium', label: '中度纠错', flag: ECC_FLAGS.medium },
};

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B58_ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B32_ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const B64_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_ALPHA.length; i++) B64_REV[B64_ALPHA.charCodeAt(i)] = i;

const B58_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < B58_ALPHA.length; i++) B58_REV[B58_ALPHA.charCodeAt(i)] = i;

const B32_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < B32_ALPHA.length; i++) {
  B32_REV[B32_ALPHA.charCodeAt(i)] = i;
  const lo = B32_ALPHA[i].toLowerCase().charCodeAt(0);
  B32_REV[lo] = i;
}
// Crockford 容错映射：i/I/l/L -> 1，o/O -> 0
B32_REV['i'.charCodeAt(0)] = 1; B32_REV['I'.charCodeAt(0)] = 1;
B32_REV['l'.charCodeAt(0)] = 1; B32_REV['L'.charCodeAt(0)] = 1;
B32_REV['o'.charCodeAt(0)] = 0; B32_REV['O'.charCodeAt(0)] = 0;

// 8B -> 11 Base58 字符分块（每块独立转换，防止单字错波及全局）
const B58_CHUNK_BYTES = 8;
const B58_CHUNK_CHARS = [0, 2, 3, 5, 6, 7, 9, 10, 11];
const B58_CHARS_TO_BYTES = { 2: 1, 3: 2, 5: 3, 6: 4, 7: 5, 9: 6, 10: 7, 11: 8 };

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

// === 通用 GF(2^m) + Reed-Solomon 交织编解码 ===
function createRS(bits, primPoly, nsym) {
  const fieldSize = 1 << bits;
  const fieldMax = fieldSize - 1;
  const maxData = fieldMax - nsym;
  const EXP = new Uint8Array(fieldMax * 2);
  const LOG = new Uint8Array(fieldSize);
  let x = 1;
  for (let i = 0; i < fieldMax; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & fieldSize) x ^= primPoly;
  }
  for (let i = fieldMax; i < fieldMax * 2; i++) EXP[i] = EXP[i - fieldMax];

  const gfMul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
  const gfDiv = (a, b) => a === 0 ? 0 : EXP[LOG[a] + fieldMax - LOG[b]];

  function polyMul(p, q) {
    const r = new Uint8Array(p.length + q.length - 1);
    for (let j = 0; j < q.length; j++) if (q[j]) {
      for (let i = 0; i < p.length; i++) if (p[i]) r[i + j] ^= gfMul(p[i], q[j]);
    }
    return r;
  }
  function polyScale(p, s) {
    const r = new Uint8Array(p.length);
    for (let i = 0; i < p.length; i++) r[i] = gfMul(p[i], s);
    return r;
  }
  function polyAdd(p, q) {
    const len = Math.max(p.length, q.length);
    const r = new Uint8Array(len);
    for (let i = 0; i < p.length; i++) r[len - p.length + i] = p[i];
    for (let i = 0; i < q.length; i++) r[len - q.length + i] ^= q[i];
    return r;
  }
  function polyEval(p, val) {
    let y = p[0];
    for (let i = 1; i < p.length; i++) y = gfMul(y, val) ^ p[i];
    return y;
  }

  let GEN = new Uint8Array([1]);
  for (let i = 0; i < nsym; i++) GEN = polyMul(GEN, new Uint8Array([1, EXP[i]]));

  function encodeBlock(data) {
    const out = new Uint8Array(data.length + nsym);
    out.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const coef = out[i];
      if (coef) for (let j = 1; j < GEN.length; j++) out[i + j] ^= gfMul(GEN[j], coef);
    }
    out.set(data, 0);
    return out;
  }

  function decodeBlock(cw) {
    const n = cw.length;
    if (n <= nsym || n > fieldMax) return { ok: false };
    const synd = new Uint8Array(nsym);
    let hasErr = false;
    for (let i = 0; i < nsym; i++) {
      const s = polyEval(cw, EXP[i]);
      synd[i] = s;
      if (s) hasErr = true;
    }
    if (!hasErr) return { ok: true, data: cw.subarray(0, n - nsym), fixed: 0 };

    // Berlekamp-Massey
    let errLoc = new Uint8Array([1]), oldLoc = new Uint8Array([1]);
    for (let i = 0; i < nsym; i++) {
      let delta = synd[i];
      for (let j = 1; j < errLoc.length; j++) {
        delta ^= gfMul(errLoc[errLoc.length - 1 - j], synd[i - j]);
      }
      const oldShifted = new Uint8Array(oldLoc.length + 1);
      oldShifted.set(oldLoc, 0);
      oldLoc = oldShifted;
      if (delta) {
        if (oldLoc.length > errLoc.length) {
          const newLoc = polyScale(oldLoc, delta);
          oldLoc = polyScale(errLoc, gfDiv(1, delta));
          errLoc = newLoc;
        }
        errLoc = polyAdd(errLoc, polyScale(oldLoc, delta));
      }
    }
    let lead = 0;
    while (lead < errLoc.length && errLoc[lead] === 0) lead++;
    if (lead) errLoc = errLoc.subarray(lead);
    const errs = errLoc.length - 1;
    if (errs <= 0 || errs * 2 > nsym) return { ok: false };

    // Chien Search
    const errPos = [];
    for (let i = 0; i < n; i++) {
      if (polyEval(errLoc, EXP[fieldMax - i]) === 0) errPos.push(n - 1 - i);
    }
    if (errPos.length !== errs) return { ok: false };

    // Forney
    const sRev = new Uint8Array(nsym);
    for (let i = 0; i < nsym; i++) sRev[i] = synd[nsym - 1 - i];
    const prod = polyMul(sRev, errLoc);
    const errEval = prod.subarray(Math.max(0, prod.length - nsym));
    const out = new Uint8Array(cw);
    for (let k = 0; k < errs; k++) {
      const pos = errPos[k];
      const pMod = (n - 1 - pos) % fieldMax;
      const xi = EXP[pMod];
      const xiInv = EXP[(fieldMax - pMod) % fieldMax];
      let denom = 0;
      for (let j = errLoc.length - 2; j >= 0; j -= 2) {
        const pow = (errLoc.length - 1 - j) - 1;
        denom ^= gfMul(errLoc[j], EXP[(LOG[xiInv] * pow) % fieldMax]);
      }
      if (denom === 0) return { ok: false };
      const num = polyEval(errEval, xiInv);
      out[pos] ^= gfMul(xi, gfDiv(num, denom));
    }
    for (let i = 0; i < nsym; i++) {
      if (polyEval(out, EXP[i]) !== 0) return { ok: false };
    }
    return { ok: true, data: out.subarray(0, n - nsym), fixed: errs };
  }

  function encodeInterleaved(syms) {
    if (syms.length === 0) return new Uint8Array(0);
    const blocks = [];
    let total = 0;
    for (let off = 0; off < syms.length; off += maxData) {
      const b = encodeBlock(syms.subarray(off, Math.min(syms.length, off + maxData)));
      blocks.push(b);
      total += b.length;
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

  function decodeInterleaved(wire) {
    if (wire.length <= nsym) return { ok: false, badBlocks: 1, totalBlocks: 1 };
    const nBlocks = Math.ceil(wire.length / fieldMax);
    const origLen = wire.length - nBlocks * nsym;
    if (origLen <= 0) return { ok: false, badBlocks: nBlocks, totalBlocks: nBlocks };
    const dLens = [];
    for (let off = 0; off < origLen; off += maxData) {
      dLens.push(Math.min(maxData, origLen - off));
    }
    if (dLens.length !== nBlocks) return { ok: false, badBlocks: nBlocks, totalBlocks: nBlocks };
    const wLens = dLens.map(d => d + nsym);
    const blocks = wLens.map(w => new Uint8Array(w));
    const maxLen = wLens[0];
    let k = 0;
    for (let j = 0; j < maxLen; j++) {
      for (let i = 0; i < blocks.length; i++) {
        if (j < wLens[i]) blocks[i][j] = wire[k++];
      }
    }
    const out = new Uint8Array(origLen);
    let off = 0, totalFixed = 0, badBlocks = 0;
    for (let i = 0; i < blocks.length; i++) {
      const r = decodeBlock(blocks[i]);
      if (!r.ok) { badBlocks++; continue; }
      out.set(r.data, off);
      off += dLens[i];
      totalFixed += r.fixed;
    }
    if (badBlocks > 0) return { ok: false, badBlocks, totalBlocks: nBlocks };
    return { ok: true, data: out, fixed: totalFixed, totalBlocks: nBlocks };
  }

  return {
    bits, fieldMax, maxData, nsym,
    unit: bits === 8 ? '字节' : '字符',
    spec: `RS(${fieldMax},${maxData})`,
    maxFix: nsym >> 1,
    encodeInterleaved,
    decodeInterleaved,
  };
}

// 字符级 GF(32)/GF(64) 与字节级 GF(256) 纠错器
const RS_CONFIGS = {
  base32: {
    light:  createRS(5, 0x25, 4),   // RS(31,27): 每 31 字修 2 错字 (~6.5%), +14.8%
    medium: createRS(5, 0x25, 6),   // RS(31,25): 每 31 字修 3 错字 (~9.7%), +24.0%
  },
  base64: {
    light:  createRS(6, 0x43, 8),   // RS(63,55): 每 63 字修 4 错字 (~6.3%), +14.5%
    medium: createRS(6, 0x43, 12),  // RS(63,51): 每 63 字修 6 错字 (~9.5%), +23.5%
  },
  base58: {
    light:  createRS(8, 0x11d, 32), // RS(255,223): 每 255B 修 16B, +14.3%
    medium: createRS(8, 0x11d, 50), // RS(255,205): 每 255B 修 25B, +24.4%
  },
};

// === 位打包 / 解包（5bit / 6bit 符号与字节互转） ===
function bytesToSymbols(bytes, bits) {
  const symLen = Math.ceil((bytes.length * 8) / bits);
  const syms = new Uint8Array(symLen);
  let acc = 0, accBits = 0, si = 0;
  const mask = (1 << bits) - 1;
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i];
    accBits += 8;
    while (accBits >= bits) {
      accBits -= bits;
      syms[si++] = (acc >> accBits) & mask;
    }
  }
  if (accBits > 0) {
    syms[si++] = (acc << (bits - accBits)) & mask;
  }
  return syms;
}

function symbolsToBytes(syms, bits) {
  const byteLen = Math.floor((syms.length * bits) / 8);
  const out = new Uint8Array(byteLen);
  let acc = 0, accBits = 0, bi = 0;
  for (let i = 0; i < syms.length; i++) {
    acc = (acc << bits) | syms[i];
    accBits += bits;
    if (accBits >= 8) {
      accBits -= 8;
      if (bi < byteLen) out[bi++] = (acc >> accBits) & 0xff;
    }
  }
  return out;
}

function symsToStr(syms, alpha) {
  const arr = new Array(syms.length);
  for (let i = 0; i < syms.length; i++) arr[i] = alpha[syms[i]];
  return arr.join('');
}

function strToSyms(str, revTable) {
  const syms = new Uint8Array(str.length);
  let unknown = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const v = code < 128 ? revTable[code] : -1;
    if (v >= 0) {
      syms[i] = v;
    } else {
      syms[i] = 0; // 保持位置对齐，交给 RS 修复
      unknown++;
    }
  }
  return { syms, unknown };
}

// === Base58 8B->11字分块编解码（O(n) 且隔离单字错） ===
function encodeBase58Chunked(bytes) {
  const parts = [];
  for (let off = 0; off < bytes.length; off += B58_CHUNK_BYTES) {
    const len = Math.min(B58_CHUNK_BYTES, bytes.length - off);
    let val = 0n;
    for (let i = 0; i < len; i++) val = (val << 8n) | BigInt(bytes[off + i]);
    const cLen = B58_CHUNK_CHARS[len];
    const chars = new Array(cLen);
    for (let i = cLen - 1; i >= 0; i--) {
      chars[i] = B58_ALPHA[Number(val % 58n)];
      val /= 58n;
    }
    parts.push(chars.join(''));
  }
  return parts.join('');
}

function decodeBase58Chunked(str) {
  const full = Math.floor(str.length / 11);
  const rem = str.length % 11;
  if (rem !== 0 && !B58_CHARS_TO_BYTES[rem]) {
    return { ok: false, reason: `Base58 长度异常 (${str.length})` };
  }
  const remBytes = rem ? B58_CHARS_TO_BYTES[rem] : 0;
  const out = new Uint8Array(full * 8 + remBytes);
  let unknown = 0, outOff = 0;

  for (let sOff = 0; sOff < str.length; ) {
    const cLen = sOff + 11 <= str.length ? 11 : rem;
    const bLen = sOff + 11 <= str.length ? 8 : remBytes;
    let val = 0n;
    for (let i = 0; i < cLen; i++) {
      const code = str.charCodeAt(sOff + i);
      const v = code < 128 ? B58_REV[code] : -1;
      if (v >= 0) {
        val = val * 58n + BigInt(v);
      } else {
        val = val * 58n;
        unknown++;
      }
    }
    for (let i = bLen - 1; i >= 0; i--) {
      out[outOff + i] = Number(val & 0xffn);
      val >>= 8n;
    }
    sOff += cLen;
    outOff += bLen;
  }
  return { ok: true, bytes: out, unknown };
}

// === 帧构建与格式化 ===
function buildFrame(payload, { compressed, isFile, enc, ecc }) {
  const hdr = new Uint8Array(HDR_SIZE);
  const hv = new DataView(hdr.buffer);
  hdr[0] = MAGIC_0;
  hdr[1] = MAGIC_1;
  hdr[2] = (compressed ? FLAG_COMP : 0) | (isFile ? FLAG_FILE : 0) | ECC_FLAGS[ecc] | ENC_FLAGS[enc];
  hv.setUint32(3, payload.length, false);
  hv.setUint32(7, 0, false);
  const crcBuf = new Uint8Array(HDR_SIZE + payload.length);
  crcBuf.set(hdr, 0);
  crcBuf.set(payload, HDR_SIZE);
  hv.setUint32(7, crc32(crcBuf), false);
  const frame = new Uint8Array(HDR_SIZE + payload.length);
  frame.set(hdr, 0);
  frame.set(payload, HDR_SIZE);
  return frame;
}

function formatText(rawStr, groupSize, separator, lineWidth) {
  let s = rawStr;
  if (groupSize > 0 && separator) {
    const groups = [];
    for (let i = 0; i < s.length; i += groupSize) groups.push(s.slice(i, i + groupSize));
    if (lineWidth > 0) {
      const lines = [];
      let cur = '';
      for (const g of groups) {
        if (!cur) cur = g;
        else if (cur.length + separator.length + g.length <= lineWidth) cur += separator + g;
        else { lines.push(cur); cur = g; }
      }
      if (cur) lines.push(cur);
      return lines.join('\n');
    }
    return groups.join(separator);
  }
  if (lineWidth > 0) {
    const lines = [];
    for (let i = 0; i < s.length; i += lineWidth) lines.push(s.slice(i, i + lineWidth));
    return lines.join('\n');
  }
  return s;
}

function encodeData(rawBytes, { fileName = '', isFile = false, enc = 'base32', ecc = 'light', compress = true, groupSize = 0, separator = ' ', lineWidth = 0 }) {
  let packed;
  if (isFile) {
    const nameBytes = Buffer.from(fileName, 'utf8');
    if (nameBytes.length > 65535) throw new Error('文件名过长（UTF-8 超过 65535 字节）');
    packed = new Uint8Array(2 + nameBytes.length + rawBytes.length);
    const dv = new DataView(packed.buffer);
    dv.setUint16(0, nameBytes.length, false);
    packed.set(nameBytes, 2);
    packed.set(rawBytes, 2 + nameBytes.length);
  } else {
    packed = new Uint8Array(rawBytes);
  }

  let payload = packed;
  let compressed = false;
  if (compress) {
    const comp = zlib.deflateRawSync(packed, { level: 9 });
    if (comp.length < packed.length) {
      payload = new Uint8Array(comp);
      compressed = true;
    }
  }

  const frame = buildFrame(payload, { compressed, isFile, enc, ecc });
  const rs = ecc !== 'none' ? RS_CONFIGS[enc][ecc] : null;
  let rawOut;
  if (enc === 'base32') {
    const syms = bytesToSymbols(frame, 5);
    const wire = rs ? rs.encodeInterleaved(syms) : syms;
    rawOut = symsToStr(wire, B32_ALPHA);
  } else if (enc === 'base64') {
    const syms = bytesToSymbols(frame, 6);
    const wire = rs ? rs.encodeInterleaved(syms) : syms;
    rawOut = symsToStr(wire, B64_ALPHA);
  } else {
    const wire = rs ? rs.encodeInterleaved(frame) : frame;
    rawOut = encodeBase58Chunked(wire);
  }

  const text = formatText(rawOut, groupSize, separator, lineWidth);
  const pureB64Len = Math.ceil((frame.length * 8) / 6);
  const effVsB64 = rawOut.length > 0 ? (pureB64Len / rawOut.length) * 100 : 100;
  return {
    text,
    rawOutLen: rawOut.length,
    rawBytesLen: rawBytes.length,
    payloadLen: payload.length,
    frameLen: frame.length,
    compressed,
    pureB64Len,
    effVsB64,
    rsSpec: rs ? `${rs.spec} (每块修 ${rs.maxFix} ${rs.unit})` : '无 (仅 CRC32 检错)',
  };
}

// === 解码（支持自动识别编码方式与纠错级别） ===
function cleanInput(str, enc) {
  let s = str.replace(/\s+/g, '');
  if (enc === 'base32') s = s.replace(/-/g, '');
  if (enc === 'base64') s = s.replace(/=+$/, '');
  return s;
}

function tryDecodeWith(inputStr, enc, ecc) {
  const cleaned = cleanInput(inputStr, enc);
  if (!cleaned) return { ok: false, reason: '输入内容为空' };
  const rs = ecc !== 'none' ? RS_CONFIGS[enc][ecc] : null;
  let frameBytes, unknown = 0, rsFixed = 0, totalBlocks = 0;

  if (enc === 'base32' || enc === 'base64') {
    const bits = enc === 'base32' ? 5 : 6;
    const rev = enc === 'base32' ? B32_REV : B64_REV;
    const parsed = strToSyms(cleaned, rev);
    unknown = parsed.unknown;
    if (unknown > 0 && !rs) return { ok: false, unknown, reason: `包含 ${unknown} 个非法字符` };
    let dataSyms = parsed.syms;
    if (rs) {
      const r = rs.decodeInterleaved(parsed.syms);
      if (!r.ok) return { ok: false, rsFail: true, badBlocks: r.badBlocks, totalBlocks: r.totalBlocks, unknown, reason: `RS 纠错失败（${r.badBlocks}/${r.totalBlocks} 块超限）` };
      dataSyms = r.data;
      rsFixed = r.fixed;
      totalBlocks = r.totalBlocks;
    }
    frameBytes = symbolsToBytes(dataSyms, bits);
  } else {
    const parsed = decodeBase58Chunked(cleaned);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    unknown = parsed.unknown;
    if (unknown > 0 && !rs) return { ok: false, unknown, reason: `包含 ${unknown} 个非法字符` };
    frameBytes = parsed.bytes;
    if (rs) {
      const r = rs.decodeInterleaved(frameBytes);
      if (!r.ok) return { ok: false, rsFail: true, badBlocks: r.badBlocks, totalBlocks: r.totalBlocks, unknown, reason: `RS 纠错失败（${r.badBlocks}/${r.totalBlocks} 块超限）` };
      frameBytes = r.data;
      rsFixed = r.fixed;
      totalBlocks = r.totalBlocks;
    }
  }

  if (frameBytes.length < HDR_SIZE) return { ok: false, reason: '数据长度不足以包含帧头' };
  if (frameBytes[0] !== MAGIC_0 || frameBytes[1] !== MAGIC_1) return { ok: false, reason: '魔数不匹配' };

  const flags = frameBytes[2];
  const hdrEncFlag = flags & ENC_MASK;
  const hdrEccFlag = flags & ECC_MASK;
  if (hdrEncFlag !== ENC_FLAGS[enc] || hdrEccFlag !== ECC_FLAGS[ecc]) {
    return { ok: false, magicHit: true, reason: '帧头参数不匹配' };
  }

  const hv = new DataView(frameBytes.buffer, frameBytes.byteOffset, HDR_SIZE);
  const origPayloadLen = hv.getUint32(3, false);
  const expectedCrc = hv.getUint32(7, false);
  if (origPayloadLen !== frameBytes.length - HDR_SIZE) {
    return { ok: false, magicHit: true, reason: `载荷长度不匹配 (期望 ${origPayloadLen}, 实际 ${frameBytes.length - HDR_SIZE})` };
  }

  const payload = frameBytes.subarray(HDR_SIZE, HDR_SIZE + origPayloadLen);
  const crcBuf = new Uint8Array(HDR_SIZE + origPayloadLen);
  crcBuf.set(frameBytes.subarray(0, HDR_SIZE), 0);
  crcBuf[7] = crcBuf[8] = crcBuf[9] = crcBuf[10] = 0;
  crcBuf.set(payload, HDR_SIZE);
  const actualCrc = crc32(crcBuf);
  if (actualCrc !== expectedCrc) {
    return { ok: false, magicHit: true, crcFail: true, reason: `CRC32 校验失败（${ecc === 'none' ? '仅检错模式无法修复' : '纠错后仍不完整'}）` };
  }

  const compressed = !!(flags & FLAG_COMP);
  const isFile = !!(flags & FLAG_FILE);
  const unpacked = compressed ? new Uint8Array(zlib.inflateRawSync(Buffer.from(payload))) : payload;
  let fileName = '', dataBytes = unpacked;
  if (isFile) {
    if (unpacked.length < 2) return { ok: false, reason: '文件帧格式损坏' };
    const nameLen = new DataView(unpacked.buffer, unpacked.byteOffset, 2).getUint16(0, false);
    if (2 + nameLen > unpacked.length) return { ok: false, reason: '文件名长度异常' };
    fileName = Buffer.from(unpacked.subarray(2, 2 + nameLen)).toString('utf8');
    dataBytes = unpacked.subarray(2 + nameLen);
  }

  return {
    ok: true,
    enc, ecc,
    compressed, isFile,
    fileName,
    dataBytes,
    payloadLen: origPayloadLen,
    rsFixed,
    rsUnit: rs ? rs.unit : '',
    rsSpec: rs ? rs.spec : '',
    totalBlocks,
    unknown,
  };
}

function rankEncodings(str) {
  const s = str.replace(/[\s-]+/g, '');
  let hasLower = false, hasPlusSlash = false, hasB32Bad = false, hasB58Bad = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch >= 'a' && ch <= 'z') hasLower = true;
    if (ch === '+' || ch === '/' || ch === '=') hasPlusSlash = true;
    const code = ch.charCodeAt(0);
    if (code >= 128 || B32_REV[code] < 0) hasB32Bad = true;
    if (code >= 128 || B58_REV[code] < 0) hasB58Bad = true;
  }
  if (hasPlusSlash) return ['base64', 'base58', 'base32'];
  if (!hasB32Bad && !hasLower) return ['base32', 'base58', 'base64'];
  if (!hasB58Bad) return ['base58', 'base64', 'base32'];
  return ['base32', 'base64', 'base58'];
}

function autoDecode(str, forceEnc = 'auto') {
  const encs = forceEnc && forceEnc !== 'auto' ? [forceEnc] : rankEncodings(str);
  const eccs = ['light', 'medium', 'none'];
  let bestFail = null;
  for (const enc of encs) {
    for (const ecc of eccs) {
      const res = tryDecodeWith(str, enc, ecc);
      if (res.ok) return res;
      if (res.magicHit || res.crcFail) {
        if (!bestFail || res.crcFail) bestFail = res;
      } else if (!bestFail) {
        bestFail = res;
      }
    }
  }
  return bestFail || { ok: false, reason: '未识别到有效编码数据' };
}

// === 工具函数 ===
function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function resolveOutPath(outCfg, autoName) {
  if (!outCfg) return path.join(process.cwd(), autoName);
  const resolved = path.resolve(outCfg);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    return path.join(resolved, autoName);
  }
  if (!path.extname(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
    return path.join(resolved, autoName);
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

function printUsage() {
  console.log('用法:');
  console.log('  编码文件: node server.js <文件路径> [-o <输出TXT路径>]');
  console.log('  编码文本: node server.js -t "<文本内容>" [-o <输出TXT路径>]');
  console.log('  标准输入: echo "hello" | node server.js - [-o <输出TXT路径>]');
  console.log('  解码校验: node server.js -d <编码文件路径> [-o <还原输出路径>]');
  console.log('配置:');
  console.log('  修改同目录 config.js（encoding / ecc / compress / lineWidth / groupSize / separator / output）');
  console.log('可选临时参数:');
  console.log('  --enc base32|base58|base64   --ecc none|light|medium   --no-comp   --wrap <列宽>');
}

function main() {
  const args = process.argv.slice(2);
  let inputArg = '', outOverride = '', textArg = null, isDecode = false, encOpt = CFG.encoding, eccOpt = CFG.ecc;
  let compOpt = !!CFG.compress, lineWidthOpt = Math.max(0, Math.floor(Number(CFG.lineWidth) || 0));
  const groupSizeOpt = Math.max(0, Math.floor(Number(CFG.groupSize) || 0));
  const sepOpt = typeof CFG.separator === 'string' ? CFG.separator : ' ';

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '-o' || a === '--out') && args[i + 1]) outOverride = args[++i];
    else if ((a === '-t' || a === '--text') && i + 1 < args.length) textArg = args[++i];
    else if (a === '-d' || a === '--decode') isDecode = true;
    else if (a === '--enc' && args[i + 1]) encOpt = args[++i].toLowerCase();
    else if (a === '--ecc' && args[i + 1]) eccOpt = args[++i].toLowerCase();
    else if (a === '--no-comp') compOpt = false;
    else if (a === '--wrap' && args[i + 1]) lineWidthOpt = Math.max(0, Math.floor(Number(args[++i]) || 0));
    else if (a === '-h' || a === '--help') { printUsage(); process.exit(0); }
    else if (!inputArg) inputArg = a;
  }

  // === 解码模式 ===
  if (isDecode) {
    let encodedText = '';
    if (textArg !== null) encodedText = textArg;
    else if (inputArg === '-') encodedText = fs.readFileSync(0, 'utf8');
    else if (inputArg && fs.existsSync(inputArg) && fs.statSync(inputArg).isFile()) encodedText = fs.readFileSync(path.resolve(inputArg), 'utf8');
    else {
      console.error('错误: 请指定要解码的文件路径或使用 -t "<编码文本>"');
      process.exit(1);
    }
    const res = autoDecode(encodedText);
    if (!res.ok) {
      console.error(`解码失败: ${res.reason}`);
      process.exit(1);
    }
    const encInfo = ENC_META[res.enc];
    const eccInfo = ECC_META[res.ecc];
    const outName = res.isFile ? res.fileName : 'decoded.txt';
    const outPath = resolveOutPath(outOverride || CFG.output || '', outName);
    if (res.isFile || outOverride) {
      fs.writeFileSync(outPath, res.dataBytes);
    }
    console.log('解码成功:');
    console.log(`  类型:     ${res.isFile ? `文件 (${res.fileName})` : '纯文本'}`);
    console.log(`  编码参数: ${encInfo.label} · ${eccInfo.label}${res.rsSpec ? ` (${res.rsSpec})` : ''} · ${res.compressed ? '已压缩' : '未压缩'}`);
    console.log(`  原始大小: ${fmtBytes(res.dataBytes.length)} (${res.dataBytes.length} B)`);
    if (res.ecc !== 'none') {
      console.log(`  纠错状态: ${res.rsFixed > 0 ? `修复 ${res.rsFixed} ${res.rsUnit}` : '0 误码'}${res.unknown > 0 ? ` (含 ${res.unknown} 个异常字符已对齐)` : ''}`);
    }
    if (res.isFile || outOverride) {
      console.log(`  输出文件: ${outPath}`);
    } else {
      console.log('  文本内容:');
      console.log(Buffer.from(res.dataBytes).toString('utf8'));
    }
    return;
  }

  // === 编码模式 ===
  if (!ENC_META[encOpt]) {
    console.error(`错误: encoding 必须是 base32 / base58 / base64，当前为 ${encOpt}`);
    process.exit(1);
  }
  if (!ECC_META[eccOpt]) {
    console.error(`错误: ecc 必须是 none / light / medium，当前为 ${eccOpt}`);
    process.exit(1);
  }

  let rawBytes, isFile = false, baseName = 'text', labelName = '直接文本输入';
  if (textArg !== null) {
    rawBytes = Buffer.from(textArg, 'utf8');
  } else if (inputArg === '-') {
    rawBytes = fs.readFileSync(0);
    labelName = '标准输入 (stdin)';
  } else if (inputArg) {
    const inputPath = path.resolve(inputArg);
    if (!fs.existsSync(inputPath) || !fs.statSync(inputPath).isFile()) {
      console.error(`错误: 文件不存在或不是普通文件 -> ${inputPath}`);
      console.error('提示: 如需直接编码文本，请使用: node server.js -t "<文本内容>"');
      process.exit(1);
    }
    isFile = true;
    baseName = path.basename(inputPath);
    labelName = baseName;
    rawBytes = fs.readFileSync(inputPath);
  } else {
    printUsage();
    process.exit(1);
  }

  const res = encodeData(rawBytes, {
    fileName: baseName,
    isFile,
    enc: encOpt,
    ecc: eccOpt,
    compress: compOpt,
    groupSize: groupSizeOpt,
    separator: sepOpt,
    lineWidth: lineWidthOpt,
  });

  const autoName = CFG.includeSpecInName
    ? `${baseName}.${encOpt}.${eccOpt}_bs.txt`
    : `${baseName}_bs.txt`;
  const outPath = resolveOutPath(outOverride || CFG.output || '', autoName);
  fs.writeFileSync(outPath, res.text, 'utf8');

  const ratio = rawBytes.length > 0 ? ` (${((res.payloadLen / rawBytes.length) * 100).toFixed(0)}%)` : '';
  console.log('生成成功:');
  console.log(`  输入来源: ${labelName} (${fmtBytes(rawBytes.length)})`);
  console.log(`  载荷大小: ${fmtBytes(res.payloadLen)} (${res.compressed ? 'deflate-raw 压缩' + ratio : '未压缩'})`);
  console.log(`  编码参数: ${ENC_META[encOpt].label} · ${ECC_META[eccOpt].label} · ${res.rsSpec}`);
  console.log(`  输出长度: ${res.rawOutLen.toLocaleString()} 字符（相对纯 Base64 效率 ${res.effVsB64.toFixed(1)}%）`);
  console.log(`  输出 TXT: ${outPath}`);
}

main();
