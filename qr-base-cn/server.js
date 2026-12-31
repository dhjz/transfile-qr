#!/usr/bin/env node
'use strict';

// 256 汉字字典离线编码 CLI（零依赖，与 cn-tool.html 协议 100% 一致）
// 用法：
//   编码文件: node server.js <文件路径> [-o <输出TXT路径>]
//   编码文本: node server.js -t "<文本内容>" [-o <输出TXT路径>]
//   标准输入: echo "hello" | node server.js - [-o <输出TXT路径>]
//   解码校验: node server.js -d <编码文件路径> [-o <还原输出路径>]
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
  ecc: 'light',
  compress: true,
  lineWidth: 0,
  lineNumbers: false,
  groupSize: 0,
  separator: ' ',
  output: '',
  includeSpecInName: false,
  exportHtml: true,
  ...userCfg,
};

// === 精选 256 个 4~10 画高辨识常用简体汉字字典表（1 汉字 = 1 字节 0x00..0xFF） ===
// 硬约束：全部 4~10 画一级常用字、0 重复、0 形近冲突、高频偏旁严格限量(<=3)、拼音全字母段打散
const HANZI_DICT = '云风水火心手牙毛牛车书文方尺互瓦片反欠公分六井丹比为冬永东北左正平布石头皮龙民兄可司击卡包半立主生田白禾乐发丝台号外耳西衣血老网州产克男告含坐声走足身角弟秀赤豆谷雨青鱼虎果画奇奔单金国周垂夜尚幸武星春南重面音食首香骨美型点前勇冒弯总省高夏乘旁桌拿笑留真爱热拳益盐盾衰蚕素瓷扇展瓶胸脑肚江海泉冰冷安宝家花草茶松桥把折指信保妈姐姑过近迎床府厚快怕说读红线纸钢铁钟狗狼鸡鸭张切剑贵队阳军空竹笔米粉华羽色羊灰灯门问航班球山岩岸城加动往得病改放故双站饭饼孩师带建虾法话享思厅升医印围充鬼麦瓜世协串亚共具典能兔条乱求册卷觉刷';
const HANZI_MAP = new Map();
for (let i = 0; i < HANZI_DICT.length; i++) HANZI_MAP.set(HANZI_DICT[i], i);

// 类 Crockford Base32 的字典外形近字 + 繁体变体自动归一化表（严格仅收字典外字符 -> 字典内唯一原字）
const HANZI_ALIAS_GROUPS = {
  // 繁体 -> 简体 + 实测高频形近字（合并同一目标字，无重复 key）
  云:'雲',风:'風凤',车:'車',书:'書',东:'東',龙:'龍',发:'發髮',乐:'樂',丝:'絲',号:'號',产:'產',声:'聲',
  鱼:'魚',画:'畫',单:'單',金:'鑫',国:'國',总:'總',爱:'愛',热:'熱',盐:'鹽',蚕:'蠶',脑:'腦惱恼',宝:'寶',
  桥:'橋侨',过:'過',说:'說',读:'讀续',红:'紅',线:'線浅',纸:'紙低',钢:'鋼刚',铁:'鐵',钟:'鐘鍾种',鸡:'雞',鸭:'鴨',
  张:'張',剑:'劍',贵:'貴',队:'隊',阳:'陽',军:'軍',笔:'筆',华:'華',灯:'燈',门:'門们',问:'問间',动:'動',
  双:'雙',饭:'飯',饼:'餅',师:'師帅',带:'帶',虾:'蝦吓',话:'話',厅:'廳广',医:'醫区',围:'圍困',麦:'麥',协:'協',
  亚:'亞',乱:'亂',册:'冊栅',觉:'覺',条:'條',头:'頭',点:'點',面:'麵',网:'網',为:'為',
  井:'并开幵廾',兔:'免冤',尚:'商',幸:'辛奈',雨:'两兩',牛:'午',禾:'木本术',田:'甲由申电',白:'自百曰',
  主:'王玉',尺:'尽',方:'万',公:'么',分:'八',欠:'久',冬:'终',石:'古右舌',皮:'波',民:'氏',兄:'只',
  击:'出',半:'办',立:'位',台:'合',外:'处',耳:'且',西:'再',衣:'农',血:'皿',老:'考',州:'洲',
  告:'吉',坐:'丛',弟:'第',秀:'秃',赤:'亦',青:'清',果:'呆',乘:'乖',旁:'傍',桌:'卓',真:'直',
  衰:'哀',素:'系',瓷:'资',扇:'扁',肚:'杜',江:'汇',海:'梅悔',冰:'咏',冷:'令',
  安:'案',茶:'查',松:'讼',折:'拆',床:'庄',厚:'原',快:'决',怕:'拍',
  狼:'狠',切:'七',空:'穿',粉:'纷',色:'绝',羊:'兰',
  灰:'炭',班:'斑',岩:'岂',城:'诚',往:'住',病:'痛',故:'敌',站:'沾',
  孩:'刻',享:'亨',思:'恩',充:'允',
  瓜:'爪',串:'中',具:'且',典:'曲',卷:'券',刷:'剧',弯:'变',省:'眉',型:'刑',
  前:'剪',冒:'胃',夏:'复',
};
const HANZI_ALIAS_MAP = new Map();
for (const [target, sources] of Object.entries(HANZI_ALIAS_GROUPS)) {
  const idx = HANZI_MAP.get(target);
  if (idx === undefined) continue;
  for (const ch of sources) {
    if (!HANZI_MAP.has(ch) && !HANZI_ALIAS_MAP.has(ch)) {
      HANZI_ALIAS_MAP.set(ch, { idx, target });
    }
  }
}

// === 协议常量（与 cn-tool.html 保持完全一致） ===
// 帧头 11B:
//   [0..1] MAGIC (0x51, 0x43 => 'QC')
//   [2]    flags: bit0=compressed(deflate-raw), bit1=isFile, bit2..3=ecc(0:none, 1:light, 2:medium)
//   [3..6] origPayloadLen (uint32 BE)
//   [7..10] crc32 (uint32 BE, 对 [hdr(crc置0) + payload] 计算)
const MAGIC_0 = 0x51, MAGIC_1 = 0x43, HDR_SIZE = 11;
const FLAG_COMP = 0x01;
const FLAG_FILE = 0x02;
const ECC_FLAGS = { none: 0x00, light: 0x04, medium: 0x08 };
const ECC_MASK = 0x0c;
const ECC_META = {
  none:   { id: 'none',   label: '仅检错',   flag: ECC_FLAGS.none },
  light:  { id: 'light',  label: '轻度纠错', flag: ECC_FLAGS.light },
  medium: { id: 'medium', label: '中度纠错', flag: ECC_FLAGS.medium },
};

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

// === GF(2^8) + Reed-Solomon 跨块交织编解码（1 汉字 = 1 字节 = 1 符号） ===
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
const gfDiv = (a, b) => a === 0 ? 0 : GF_EXP[GF_LOG[a] + 255 - GF_LOG[b]];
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
  const len = Math.max(p.length, q.length), r = new Uint8Array(len);
  for (let i = 0; i < p.length; i++) r[len - p.length + i] = p[i];
  for (let i = 0; i < q.length; i++) r[len - q.length + i] ^= q[i];
  return r;
}
function polyEval(p, x) {
  let y = p[0];
  for (let i = 1; i < p.length; i++) y = gfMul(y, x) ^ p[i];
  return y;
}

function createRS256(nsym) {
  const maxData = 255 - nsym;
  let GEN = new Uint8Array([1]);
  for (let i = 0; i < nsym; i++) GEN = polyMul(GEN, new Uint8Array([1, GF_EXP[i]]));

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
    if (n <= nsym || n > 255) return { ok: false };
    const synd = new Uint8Array(nsym);
    let hasErr = false;
    for (let i = 0; i < nsym; i++) {
      const s = polyEval(cw, GF_EXP[i]);
      synd[i] = s;
      if (s) hasErr = true;
    }
    if (!hasErr) return { ok: true, data: cw.subarray(0, n - nsym), fixed: 0 };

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

    const errPos = [];
    for (let i = 0; i < n; i++) {
      if (polyEval(errLoc, GF_EXP[255 - i]) === 0) errPos.push(n - 1 - i);
    }
    if (errPos.length !== errs) return { ok: false };

    const sRev = new Uint8Array(nsym);
    for (let i = 0; i < nsym; i++) sRev[i] = synd[nsym - 1 - i];
    const prod = polyMul(sRev, errLoc);
    const errEval = prod.subarray(Math.max(0, prod.length - nsym));
    const out = new Uint8Array(cw);
    for (let k = 0; k < errs; k++) {
      const pos = errPos[k];
      const pMod = (n - 1 - pos) % 255;
      const xi = GF_EXP[pMod];
      const xiInv = GF_EXP[(255 - pMod) % 255];
      let denom = 0;
      for (let j = errLoc.length - 2; j >= 0; j -= 2) {
        const pow = (errLoc.length - 1 - j) - 1;
        denom ^= gfMul(errLoc[j], GF_EXP[(GF_LOG[xiInv] * pow) % 255]);
      }
      if (denom === 0) return { ok: false };
      out[pos] ^= gfMul(xi, gfDiv(polyEval(errEval, xiInv), denom));
    }
    for (let i = 0; i < nsym; i++) {
      if (polyEval(out, GF_EXP[i]) !== 0) return { ok: false };
    }
    return { ok: true, data: out.subarray(0, n - nsym), fixed: errs };
  }

  function encodeInterleaved(data) {
    if (data.length === 0) return new Uint8Array(0);
    const blocks = [];
    let total = 0;
    for (let off = 0; off < data.length; off += maxData) {
      const b = encodeBlock(data.subarray(off, Math.min(data.length, off + maxData)));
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

  function decodeInterleaved(wire) {
    if (wire.length <= nsym) return { ok: false, badBlocks: 1, totalBlocks: 1 };
    const nBlocks = Math.ceil(wire.length / 255);
    const origLen = wire.length - nBlocks * nsym;
    if (origLen <= 0) return { ok: false, badBlocks: nBlocks, totalBlocks: nBlocks };
    const dLens = [];
    for (let off = 0; off < origLen; off += maxData) dLens.push(Math.min(maxData, origLen - off));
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
    nsym, maxData, maxFix: nsym >> 1,
    spec: `RS(255,${maxData})`,
    encodeInterleaved,
    decodeInterleaved,
  };
}

const RS_MODES = {
  light:  createRS256(32), // RS(255,223): 每 255 字修 16 错字
  medium: createRS256(50), // RS(255,205): 每 255 字修 25 错字
};

// === 帧构建、汉字映射与排版 ===
function buildFrame(payload, { compressed, isFile, ecc }) {
  const hdr = new Uint8Array(HDR_SIZE);
  const hv = new DataView(hdr.buffer);
  hdr[0] = MAGIC_0; hdr[1] = MAGIC_1;
  hdr[2] = (compressed ? FLAG_COMP : 0) | (isFile ? FLAG_FILE : 0) | ECC_FLAGS[ecc];
  hv.setUint32(3, payload.length, false);
  hv.setUint32(7, 0, false);
  const crcBuf = new Uint8Array(HDR_SIZE + payload.length);
  crcBuf.set(hdr, 0); crcBuf.set(payload, HDR_SIZE);
  hv.setUint32(7, crc32(crcBuf), false);
  const frame = new Uint8Array(HDR_SIZE + payload.length);
  frame.set(hdr, 0); frame.set(payload, HDR_SIZE);
  return frame;
}

function bytesToHanzi(bytes) {
  const out = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = HANZI_DICT[bytes[i]];
  return out.join('');
}

function formatHanzi(rawStr, { groupSize = 0, separator = ' ', lineWidth = 0, lineNumbers = false }) {
  const joinGroups = s => {
    if (groupSize > 0 && separator) {
      const gs = [];
      for (let i = 0; i < s.length; i += groupSize) gs.push(s.slice(i, i + groupSize));
      return gs.join(separator);
    }
    return s;
  };
  if (lineWidth > 0) {
    const lines = [];
    const totalLines = Math.ceil(rawStr.length / lineWidth);
    const pad = Math.max(2, String(totalLines).length);
    for (let i = 0, idx = 1; i < rawStr.length; i += lineWidth, idx++) {
      const body = joinGroups(rawStr.slice(i, i + lineWidth));
      lines.push(lineNumbers ? `${String(idx).padStart(pad, '0')}: ${body}` : body);
    }
    return lines.join('\n');
  }
  return joinGroups(rawStr);
}

function parseHanzi(inputStr) {
  // 剥离每行行首行号（如 "01: " / "12| " / "03、"）
  const lines = inputStr.split(/\r?\n/);
  const bytes = [];
  let unknown = 0, aliasFixed = 0;
  const aliasHits = new Map();
  for (const rawLine of lines) {
    const line = rawLine.replace(/^\s*\d{1,5}\s*[:：|、.\-]\s*/, '');
    for (const ch of line) {
      const v = HANZI_MAP.get(ch);
      if (v !== undefined) {
        bytes.push(v);
      } else {
        const a = HANZI_ALIAS_MAP.get(ch);
        if (a !== undefined) {
          bytes.push(a.idx);
          aliasFixed++;
          const key = `${ch}→${a.target}`;
          aliasHits.set(key, (aliasHits.get(key) || 0) + 1);
        } else if (/[\u4e00-\u9fff]/.test(ch)) {
          // 其余字典外汉字保持占位对齐，交给 RS 自动修复
          bytes.push(0);
          unknown++;
        }
      }
      // 空白、标点、英数字等排版符直接忽略
    }
  }
  return { bytes: new Uint8Array(bytes), unknown, aliasFixed, aliasHits };
}

function encodeData(rawBytes, { fileName = '', isFile = false, ecc = 'light', compress = true, groupSize = 0, separator = ' ', lineWidth = 0, lineNumbers = false }) {
  let packed;
  if (isFile) {
    const nameBytes = Buffer.from(fileName, 'utf8');
    if (nameBytes.length > 65535) throw new Error('文件名过长（UTF-8 超过 65535 字节）');
    packed = new Uint8Array(2 + nameBytes.length + rawBytes.length);
    new DataView(packed.buffer).setUint16(0, nameBytes.length, false);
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

  const frame = buildFrame(payload, { compressed, isFile, ecc });
  const rs = ecc !== 'none' ? RS_MODES[ecc] : null;
  const wire = rs ? rs.encodeInterleaved(frame) : frame;
  const rawOut = bytesToHanzi(wire);
  const text = formatHanzi(rawOut, { groupSize, separator, lineWidth, lineNumbers });
  const pureB64Len = Math.ceil((frame.length * 8) / 6);
  const charEffVsB64 = rawOut.length > 0 ? (pureB64Len / rawOut.length) * 100 : 100;
  return {
    text,
    hanziLen: rawOut.length,
    rawBytesLen: rawBytes.length,
    payloadLen: payload.length,
    frameLen: frame.length,
    compressed,
    pureB64Len,
    charEffVsB64,
    rsSpec: rs ? `${rs.spec} (每 255 字修 ${rs.maxFix} 字)` : '无 (仅 CRC32 检错)',
  };
}

function tryDecodeWith(parsed, ecc) {
  if (parsed.bytes.length === 0) return { ok: false, reason: '未检测到有效编码汉字' };
  const rs = ecc !== 'none' ? RS_MODES[ecc] : null;
  if (parsed.unknown > 0 && !rs) {
    return { ok: false, unknown: parsed.unknown, reason: `包含 ${parsed.unknown} 个字典外汉字` };
  }
  let frameBytes = parsed.bytes;
  let rsFixed = 0, totalBlocks = 0;
  if (rs) {
    const r = rs.decodeInterleaved(parsed.bytes);
    if (!r.ok) {
      return { ok: false, rsFail: true, badBlocks: r.badBlocks, totalBlocks: r.totalBlocks, unknown: parsed.unknown, reason: `RS 纠错失败（${r.badBlocks}/${r.totalBlocks} 块超限）` };
    }
    frameBytes = r.data; rsFixed = r.fixed; totalBlocks = r.totalBlocks;
  }

  if (frameBytes.length < HDR_SIZE) return { ok: false, reason: '长度不足以包含帧头' };
  if (frameBytes[0] !== MAGIC_0 || frameBytes[1] !== MAGIC_1) return { ok: false, reason: '魔数不匹配' };
  const flags = frameBytes[2];
  if ((flags & ECC_MASK) !== ECC_FLAGS[ecc]) return { ok: false, magicHit: true, reason: '纠错级别不匹配' };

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
  if (crc32(crcBuf) !== expectedCrc) {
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
    ok: true, ecc, compressed, isFile, fileName, dataBytes,
    payloadLen: origPayloadLen, rsFixed,
    rsSpec: rs ? rs.spec : '',
    totalBlocks, unknown: parsed.unknown,
    aliasFixed: parsed.aliasFixed,
    aliasHits: parsed.aliasHits,
  };
}

function autoDecode(inputStr, forceEcc = 'auto') {
  const parsed = parseHanzi(inputStr);
  const eccs = forceEcc && forceEcc !== 'auto' ? [forceEcc] : ['light', 'medium', 'none'];
  let bestFail = null;
  for (const ecc of eccs) {
    const res = tryDecodeWith(parsed, ecc);
    if (res.ok) return res;
    if (res.magicHit || res.crcFail) {
      if (!bestFail || res.crcFail) bestFail = res;
    } else if (!bestFail) {
      bestFail = res;
    }
  }
  return bestFail || { ok: false, reason: '未识别到有效汉字编码数据' };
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

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildViewerHtml({ title, text, statsLine }) {
  const safeTitle = escapeHtml(title);
  const safeText = escapeHtml(text);
  const safeStats = escapeHtml(statsLine);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} · 256 汉字展示</title>
<style>
:root { --accent: #0d9488; --accent-soft: #f0fdfa; --border: #e2e8f0; --border-strong: #cbd5e1; --surface: #fff; --surface-sub: #f8fafc; --text: #0f172a; --text-3: #64748b; --shadow-md: 0 6px 20px -4px rgba(15,23,42,.10); --cn-font: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", "Heiti SC", system-ui, sans-serif; --mono: "Consolas", "SFMono-Regular", ui-monospace, monospace; }
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; min-height: 100vh; background: #fff; color: #000; }
body { padding: 8px 10px; }
body.clean .bar, body.clean .toast { opacity: 0; pointer-events: none; }
#text { margin: 0 auto; width: 100%; white-space: pre-wrap; word-break: break-all; font-family: var(--cn-font); font-size: 20px; line-height: 1.2; letter-spacing: 0.4px; color: #000; font-weight: 400; user-select: text; }
#text.bold { font-weight: 600; }
.bar { position: fixed; right: 14px; bottom: 14px; z-index: 160; max-width: calc(100vw - 28px); flex-wrap: wrap; display: inline-flex; align-items: center; gap: 5px 6px; padding: 6px 10px; border-radius: 14px; background: rgba(255,255,255,.95); border: 1px solid var(--border-strong); box-shadow: var(--shadow-md); backdrop-filter: blur(8px); transition: opacity .18s; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
.btn { height: 26px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; }
.btn:hover { background: var(--surface-sub); }
.btn.on { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); font-weight: 600; }
.btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn-primary:hover { background: #0f766e; }
input[type="range"] { width: 82px; accent-color: var(--accent); cursor: pointer; }
.sep { width: 1px; height: 18px; background: var(--border); flex-shrink: 0; }
.lbl { font-size: 11px; color: var(--text-3); white-space: nowrap; }
.val { min-width: 36px; text-align: center; font-size: 11.5px; font-family: var(--mono); color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; }
.stat { font-size: 11px; color: var(--text-3); font-family: var(--mono); white-space: nowrap; padding: 0 2px; }
.stat-btn { height: 26px; padding: 0 9px; border-radius: 999px; border: 1px solid #99f6e4; background: var(--accent-soft); color: var(--accent); font-size: 11.5px; font-family: var(--mono); font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer; white-space: nowrap; }
.stat-btn:hover { background: #ccfbf1; }
.toast { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 200; padding: 6px 14px; border-radius: 999px; background: rgba(15,23,42,.86); color: #fff; font-size: 12px; pointer-events: none; opacity: 0; transition: opacity .2s; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
.toast.show { opacity: 1; }
</style>
</head>
<body>
<pre id="text">${safeText}</pre>
<div class="bar" id="bar">
  <button type="button" class="stat-btn" id="statBtn" title="实时每行/总字数 · 点击复制 AI 防漏字抄写提示词">- 字/行 · - 字</button>
  <span class="sep"></span>
  <span class="stat">${safeStats}</span>
  <span class="sep"></span>
  <button type="button" class="btn" id="boldBtn" title="切换加粗（抗 JPG 压缩）">加粗</button>
  <span class="sep"></span>
  <span class="lbl">字号</span>
  <button type="button" class="btn" id="fontDec">−</button>
  <input type="range" id="fontRange" min="10" max="72" step="1" value="20">
  <button type="button" class="btn" id="fontInc">+</button>
  <span class="val" id="fontVal">20px</span>
  <span class="sep"></span>
  <span class="lbl">宽度</span>
  <input type="range" id="widthRange" min="25" max="100" step="1" value="100">
  <span class="val" id="widthVal">100%</span>
  <span class="sep"></span>
  <span class="lbl">字距</span>
  <button type="button" class="btn" id="gapDec">−</button>
  <span class="val" id="gapVal">0.4px</span>
  <button type="button" class="btn" id="gapInc">+</button>
  <span class="sep"></span>
  <span class="lbl">行高</span>
  <button type="button" class="btn" id="lhDec">−</button>
  <span class="val" id="lhVal">1.2</span>
  <button type="button" class="btn" id="lhInc">+</button>
  <span class="sep"></span>
  <button type="button" class="btn" id="fitBtn" title="自动计算铺满当前视口的最大字号">自适应</button>
  <button type="button" class="btn" id="copyBtn">复制</button>
  <button type="button" class="btn btn-primary" id="hideBtn" title="隐藏工具栏便于纯净截图 (快捷键 H)">隐藏栏</button>
</div>
<div class="toast" id="toast"></div>
<script>
const FONT_MIN = 10, FONT_MAX = 72, WIDTH_MIN = 25, WIDTH_MAX = 100, GAP_MIN = -1.0, GAP_MAX = 12.0, LH_MIN = 1.0, LH_MAX = 2.5;
const round1 = n => Math.round(n * 10) / 10;
const textEl = document.getElementById('text'), toastEl = document.getElementById('toast'), statBtn = document.getElementById('statBtn');
const boldBtn = document.getElementById('boldBtn'), fontRange = document.getElementById('fontRange'), fontVal = document.getElementById('fontVal');
const widthRange = document.getElementById('widthRange'), widthVal = document.getElementById('widthVal');
const gapVal = document.getElementById('gapVal'), lhVal = document.getElementById('lhVal');
let fontSize = 20, widthPct = 100, gapPx = 0.4, lh = 1.2, isBold = false, tmr = null;
try {
  const sf = Number(localStorage.getItem('qr_cn_zen_font')); if (sf >= FONT_MIN && sf <= FONT_MAX) fontSize = sf;
  const sw = Number(localStorage.getItem('qr_cn_zen_width')); if (sw >= WIDTH_MIN && sw <= WIDTH_MAX) widthPct = sw;
  const sgRaw = localStorage.getItem('qr_cn_zen_gap'); if (sgRaw !== null && !Number.isNaN(Number(sgRaw))) { const sg = Number(sgRaw); if (sg >= GAP_MIN && sg <= GAP_MAX) gapPx = round1(sg); }
  const sl = Number(localStorage.getItem('qr_cn_zen_lh')); if (sl >= LH_MIN && sl <= LH_MAX) lh = round1(sl);
  isBold = localStorage.getItem('qr_cn_bold') === '1';
} catch {}
function toast(msg, ms = 1800) {
  toastEl.textContent = msg; toastEl.classList.add('show');
  clearTimeout(tmr); tmr = setTimeout(() => toastEl.classList.remove('show'), ms);
}
function measureLines() {
  const text = textEl.textContent || '';
  if (!text) return null;
  const prefixRe = /^\\s*\\d{1,5}\\s*[:：|、.\\-]\\s*/;
  const explicit = text.split('\\n');
  if (explicit.length > 1) {
    const hasNums = explicit.every(l => prefixRe.test(l));
    const counts = explicit.map(l => l.replace(prefixRe, '').replace(/\\s+/g, '').length);
    return { perLine: counts[0], lines: counts.length, lastLen: counts[counts.length - 1], total: counts.reduce((a, b) => a + b, 0), hasNums };
  }
  const total = text.replace(/\\s+/g, '').length;
  const node = textEl.firstChild;
  if (!node || node.nodeType !== 3 || !node.length) return { perLine: total, lines: 1, lastLen: total, total, hasNums: false };
  const range = document.createRange();
  range.setStart(node, 0); range.setEnd(node, 1);
  const firstRect = range.getClientRects()[0];
  if (!firstRect) return { perLine: total, lines: 1, lastLen: total, total, hasNums: false };
  const y0 = firstRect.top;
  let lo = 1, hi = node.length, cut = node.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    range.setStart(node, mid - 1); range.setEnd(node, mid);
    const r = range.getClientRects()[0];
    if (r && Math.abs(r.top - y0) < firstRect.height * 0.5) { cut = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  const perLine = text.slice(0, cut).replace(/\\s+/g, '').length || total;
  const lines = perLine > 0 ? Math.ceil(total / perLine) : 1;
  return { perLine, lines, lastLen: total - (lines - 1) * perLine, total, hasNums: false };
}
function buildPrompt(m) {
  if (!m || !m.total) return '';
  const numTip = m.hasNums ? '忽略每行行首行号，' : '';
  if (m.lines <= 1) return '严格逐字抄写，' + numTip + '特别注意保留连续重复字（如 队队、片片、脑脑），共 1 行，总共 ' + m.total + ' 字。';
  const lastTip = m.lastLen === m.perLine ? '' : '（最后一行 ' + m.lastLen + ' 字除外）';
  return '严格逐字抄写，' + numTip + '特别注意保留连续重复字（如 队队、片片、脑脑），每行必须恰好 ' + m.perLine + ' 个字' + lastTip + '，总共 ' + m.total + ' 字。';
}
function updateStats() {
  const m = measureLines();
  if (!m) return;
  statBtn.textContent = m.perLine + '字/行 · ' + m.lines + '行 · ' + m.total + '字';
  statBtn.title = buildPrompt(m) + '（点击复制）';
}
function setFont(px) {
  fontSize = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(px)));
  textEl.style.fontSize = fontSize + 'px'; fontRange.value = String(fontSize); fontVal.textContent = fontSize + 'px';
  try { localStorage.setItem('qr_cn_zen_font', String(fontSize)); } catch {}
  requestAnimationFrame(updateStats);
}
function setWidth(pct) {
  widthPct = Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, Math.round(pct)));
  textEl.style.width = widthPct + '%'; widthRange.value = String(widthPct); widthVal.textContent = widthPct + '%';
  try { localStorage.setItem('qr_cn_zen_width', String(widthPct)); } catch {}
  requestAnimationFrame(updateStats);
}
function setGap(px) {
  gapPx = round1(Math.max(GAP_MIN, Math.min(GAP_MAX, px)));
  textEl.style.letterSpacing = gapPx.toFixed(1) + 'px'; gapVal.textContent = gapPx.toFixed(1) + 'px';
  try { localStorage.setItem('qr_cn_zen_gap', gapPx.toFixed(1)); } catch {}
  requestAnimationFrame(updateStats);
}
function setLH(v) {
  lh = round1(Math.max(LH_MIN, Math.min(LH_MAX, v)));
  textEl.style.lineHeight = lh.toFixed(1); lhVal.textContent = lh.toFixed(1);
  try { localStorage.setItem('qr_cn_zen_lh', lh.toFixed(1)); } catch {}
  requestAnimationFrame(updateStats);
}
function setBold(on) {
  isBold = !!on; textEl.classList.toggle('bold', isBold); boldBtn.classList.toggle('on', isBold);
  try { localStorage.setItem('qr_cn_bold', isBold ? '1' : '0'); } catch {}
  requestAnimationFrame(updateStats);
}
statBtn.onclick = async () => {
  const txt = buildPrompt(measureLines());
  if (!txt) return;
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(txt); toast('已复制 AI 抄写提示词'); return; } } catch {}
  const ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.left = '-9999px';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); toast('已复制 AI 抄写提示词'); } catch { toast('复制失败'); }
  ta.remove();
};
window.addEventListener('resize', () => requestAnimationFrame(updateStats));
function fitFont() {
  const cs = getComputedStyle(document.body);
  const availH = window.innerHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const availW = (window.innerWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) * (widthPct / 100);
  let lo = FONT_MIN, hi = FONT_MAX, best = FONT_MIN;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    textEl.style.fontSize = mid + 'px';
    if (textEl.scrollHeight <= availH && textEl.scrollWidth <= availW + 1) { best = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  setFont(best); toast('已自适应字号：' + best + 'px');
}
setFont(fontSize); setWidth(widthPct); setGap(gapPx); setLH(lh); setBold(isBold);
boldBtn.onclick = () => setBold(!isBold);
document.getElementById('fontDec').onclick = () => setFont(fontSize - (fontSize > 24 ? 2 : 1));
document.getElementById('fontInc').onclick = () => setFont(fontSize + (fontSize >= 24 ? 2 : 1));
fontRange.oninput = () => setFont(Number(fontRange.value));
widthRange.oninput = () => setWidth(Number(widthRange.value));
document.getElementById('gapDec').onclick = () => setGap(gapPx - 0.1);
document.getElementById('gapInc').onclick = () => setGap(gapPx + 0.1);
document.getElementById('lhDec').onclick = () => setLH(lh - 0.1);
document.getElementById('lhInc').onclick = () => setLH(lh + 0.1);
document.getElementById('fitBtn').onclick = fitFont;
document.getElementById('hideBtn').onclick = () => { document.body.classList.add('clean'); toast('已隐藏工具栏 · 按 H 恢复', 1400); };
document.getElementById('copyBtn').onclick = async () => {
  const txt = textEl.textContent;
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(txt); toast('已复制'); return; }
  } catch {}
  const ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.left = '-9999px';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); toast('已复制'); } catch { toast('复制失败，请手动全选'); }
  ta.remove();
};
window.addEventListener('wheel', e => {
  if (e.ctrlKey) { e.preventDefault(); setFont(fontSize + (e.deltaY < 0 ? 1 : -1)); }
}, { passive: false });
document.addEventListener('keydown', e => {
  if (e.key === 'h' || e.key === 'H') { document.body.classList.toggle('clean'); }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); setFont(fontSize + 1); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); setFont(fontSize - 1); }
});
<\/script>
</body>
</html>`;
}

function printUsage() {
  console.log('用法:');
  console.log('  编码文件: node server.js <文件路径> [-o <输出TXT路径>]');
  console.log('  编码文本: node server.js -t "<文本内容>" [-o <输出TXT路径>]');
  console.log('  标准输入: echo "hello" | node server.js - [-o <输出TXT路径>]');
  console.log('  解码校验: node server.js -d <编码文件路径> [-o <还原输出路径>]');
  console.log('配置:');
  console.log('  修改同目录 config.js（ecc / compress / lineWidth / lineNumbers / groupSize / separator / output）');
  console.log('可选临时参数:');
  console.log('  --ecc none|light|medium   --no-comp   --wrap <字数>   --line-nums   --no-html');
}

function main() {
  const args = process.argv.slice(2);
  let inputArg = '', outOverride = '', textArg = null, isDecode = false, eccOpt = CFG.ecc;
  let compOpt = !!CFG.compress, lineWidthOpt = Math.max(0, Math.floor(Number(CFG.lineWidth) || 0));
  let lineNumsOpt = !!CFG.lineNumbers;
  let exportHtmlOpt = CFG.exportHtml !== false;
  const groupSizeOpt = Math.max(0, Math.floor(Number(CFG.groupSize) || 0));
  const sepOpt = typeof CFG.separator === 'string' ? CFG.separator : ' ';

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '-o' || a === '--out') && args[i + 1]) outOverride = args[++i];
    else if ((a === '-t' || a === '--text') && i + 1 < args.length) textArg = args[++i];
    else if (a === '-d' || a === '--decode') isDecode = true;
    else if (a === '--ecc' && args[i + 1]) eccOpt = args[++i].toLowerCase();
    else if (a === '--no-comp') compOpt = false;
    else if (a === '--wrap' && args[i + 1]) lineWidthOpt = Math.max(0, Math.floor(Number(args[++i]) || 0));
    else if (a === '--line-nums') lineNumsOpt = true;
    else if (a === '--no-html') exportHtmlOpt = false;
    else if (a === '-h' || a === '--help') { printUsage(); process.exit(0); }
    else if (!inputArg) inputArg = a;
  }

  if (isDecode) {
    let encodedText = '';
    if (textArg !== null) encodedText = textArg;
    else if (inputArg === '-') encodedText = fs.readFileSync(0, 'utf8');
    else if (inputArg && fs.existsSync(inputArg) && fs.statSync(inputArg).isFile()) encodedText = fs.readFileSync(path.resolve(inputArg), 'utf8');
    else { console.error('错误: 请指定要解码的文件路径或使用 -t "<汉字编码文本>"'); process.exit(1); }

    const res = autoDecode(encodedText);
    if (!res.ok) { console.error(`解码失败: ${res.reason}`); process.exit(1); }

    const outName = res.isFile ? res.fileName : 'decoded.txt';
    const outPath = resolveOutPath(outOverride || CFG.output || '', outName);
    if (res.isFile || outOverride) fs.writeFileSync(outPath, res.dataBytes);

    console.log('解码成功:');
    console.log(`  类型:     ${res.isFile ? `文件 (${res.fileName})` : '纯文本'}`);
    console.log(`  编码参数: 256 汉字字典 · ${ECC_META[res.ecc].label}${res.rsSpec ? ` (${res.rsSpec})` : ''} · ${res.compressed ? '已压缩' : '未压缩'}`);
    console.log(`  原始大小: ${fmtBytes(res.dataBytes.length)} (${res.dataBytes.length} B)`);
    if (res.aliasFixed > 0) {
      const detail = [...res.aliasHits.entries()].map(([k, n]) => n > 1 ? `${k}×${n}` : k).join(', ');
      console.log(`  形近归一: 自动替换 ${res.aliasFixed} 字 (${detail})`);
    }
    if (res.ecc !== 'none') {
      console.log(`  纠错状态: ${res.rsFixed > 0 ? `修复 ${res.rsFixed} 汉字` : '0 误码'}${res.unknown > 0 ? ` (含 ${res.unknown} 个字典外汉字已对齐)` : ''}`);
    }
    if (res.isFile || outOverride) console.log(`  输出文件: ${outPath}`);
    else { console.log('  文本内容:'); console.log(Buffer.from(res.dataBytes).toString('utf8')); }
    return;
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
    fileName: baseName, isFile, ecc: eccOpt, compress: compOpt,
    groupSize: groupSizeOpt, separator: sepOpt,
    lineWidth: lineWidthOpt, lineNumbers: lineNumsOpt,
  });

  const autoName = CFG.includeSpecInName
    ? `${baseName}.${eccOpt}_cn.txt`
    : `${baseName}_cn.txt`;
  const outPath = resolveOutPath(outOverride || CFG.output || '', autoName);
  fs.writeFileSync(outPath, res.text, 'utf8');

  let htmlPath = '';
  const ratio = rawBytes.length > 0 ? ` (${((res.payloadLen / rawBytes.length) * 100).toFixed(1)}%)` : '';
  if (exportHtmlOpt) {
    const htmlAutoName = CFG.includeSpecInName
      ? `${baseName}.${eccOpt}.html`
      : `${baseName}.html`;
    htmlPath = path.join(path.dirname(outPath), htmlAutoName);
    const statsLine = `${baseName} · 原 ${fmtBytes(rawBytes.length)}${res.compressed ? ` → 压缩 ${fmtBytes(res.payloadLen)}` : ''} · ${res.hanziLen.toLocaleString()} 字`;
    fs.writeFileSync(htmlPath, buildViewerHtml({ title: baseName, text: res.text, statsLine }), 'utf8');
  }

  console.log('生成成功:');
  console.log(`  输入来源: ${labelName} (${fmtBytes(rawBytes.length)})`);
  console.log(`  载荷大小: ${fmtBytes(res.payloadLen)} (${res.compressed ? 'deflate-raw 压缩' + ratio : '未压缩'})`);
  console.log(`  编码参数: 256 汉字字典 (1字=1B) · ${ECC_META[eccOpt].label} · ${res.rsSpec}`);
  const ratioPct = res.pureB64Len > 0 ? ((res.hanziLen / res.pureB64Len) * 100).toFixed(1) : '100.0';
  console.log(`  输出字数: ${res.hanziLen.toLocaleString()} 个汉字（字数为纯 Base64 的 ${ratioPct}%）`);
  console.log(`  输出 TXT: ${outPath}`);
  if (htmlPath) console.log(`  输出 HTML: ${htmlPath}`);
}

main();
