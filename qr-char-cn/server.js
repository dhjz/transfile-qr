#!/usr/bin/env node
'use strict';

// 256 汉字矩阵（纯前端模板匹配）离线 CLI 生成器（零外部依赖）
// 说明：零依赖 Node.js 不内置系统字体光栅化引擎，本脚本生成可双击离线打开的 <原文件名>_cnm.html
//       （内置高清 Canvas 汉字矩阵渲染、全屏、多帧翻页、下载 PNG），并可选同步导出 <原文件名>_cnm.txt。
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const cfgPath = path.join(__dirname, 'config.js');
let userCfg = {};
if (fs.existsSync(cfgPath)) { delete require.cache[require.resolve(cfgPath)]; userCfg = require(cfgPath) || {}; }
const CFG = {
  dict: 'std', ecc: 'light', cols: 'auto', cellSize: 16,
  fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "SimHei", sans-serif',
  bold: false, header: 'bar', border: 'black', cal: true, theme: 'light', maxRows: 0, compress: true,
  pngMaxWidth: 1900, pngMaxHeight: 900, output: '', includeSpecInName: false, debug: false,
  ...userCfg,
};
const VALID_OUTPUTS = ['txt', 'html', 'png'];
function parseOutputsList(val) {
  const arr = Array.isArray(val) ? val : String(val).split(',');
  const list = [...new Set(arr.map(x => String(x || '').trim().toLowerCase()).filter(Boolean))];
  const bad = list.filter(x => !VALID_OUTPUTS.includes(x));
  if (bad.length) return { error: `outputs 仅支持 ${VALID_OUTPUTS.join('/')}，发现无效项: ${bad.join(', ')}` };
  if (!list.length) return { error: `outputs 不能为空，可选值为 ${VALID_OUTPUTS.join('/')}` };
  return { set: new Set(list) };
}

const HANZI_DICT = '云风水火心手牙毛牛车书文方尺互瓦片反欠公分六井丹比为冬永东北左正平布石头皮龙民兄可司击卡包半立主生田白禾乐发丝台号外耳西衣血老网州产克男告含坐声走足身角弟秀赤豆谷雨青鱼虎果画奇奔单金国周垂夜尚幸武星春南重面音食首香骨美型点前勇冒弯总省高夏乘旁桌拿笑留真爱热拳益盐盾衰蚕素瓷扇展瓶胸脑肚江海泉冰冷安宝家花草茶松桥把折指信保妈姐姑过近迎床府厚快怕说读红线纸钢铁钟狗狼鸡鸭张切剑贵队阳军空竹笔米粉华羽色羊灰灯门问航班球山岩岸城加动往得病改放故双站饭饼孩师带建虾法话享思厅升医印围充鬼麦瓜世协串亚共具典能兔条乱求册卷觉刷';
const HANZI_DICT_SPARSE = '十人乃七了八九儿厂久飞习乡寸广之山么万上凡夕小女口卫叉以父化队斗不引办孔公幻允少水贝分区双瓦介反火毛今仓书六牛风无比匀仍午尺开打业召必乐印世圣对丛仗纠功冬包旧汇节布处幼瓜讨奶加叫丙发正写本母匆孕丘占兰归穴巧龙议左边饥闪只仙犯同决壮吃式吸肉劣巡纤帆场权冰华记孙夸爷论众似长迈羽伏延名创闯农朵灯西齐协次企江划达件芝师旬尽州宅忙传阶托列老迅戏杂约观如刘讲访伞优红月尘危轨休份伐导军岂多行灰兆执灿邻沉没花我沙呀足改豆汽识纳先玛补形连张私评抗序买但壳秀护纽妙吧严伸针戒兵何陈李驴余投判扶鸡吹应返究纹妥灵抓灾角纯诉岛苍财均违';
const DICTS = { std: HANZI_DICT, sparse: HANZI_DICT_SPARSE };
const MAGIC_0 = 0x48, MAGIC_1 = 0x43, HDR_SIZE = 11, MULTI_HDR_SIZE = 17;
const FLAG_COMP = 0x01, FLAG_FILE = 0x02, FLAG_MULTI = 0x20;
const ECC_FLAGS = { none: 0x00, light: 0x04, medium: 0x08 };
const ECC_IDS = { none: 0, light: 1, medium: 2 };
const ECC_LABELS = { none: '仅检错', light: '轻度纠错', medium: '中度纠错' };
const META_MAGIC = 0x31;

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0;
}
function createRS256(nsym) {
  const maxData = 255 - nsym, EXP = new Uint8Array(510), LOG = new Uint8Array(256);
  let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 510; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
  const polyMul = (p, q) => {
    const r = new Uint8Array(p.length + q.length - 1);
    for (let j = 0; j < q.length; j++) if (q[j]) for (let i = 0; i < p.length; i++) if (p[i]) r[i + j] ^= mul(p[i], q[j]);
    return r;
  };
  let GEN = new Uint8Array([1]); for (let i = 0; i < nsym; i++) GEN = polyMul(GEN, new Uint8Array([1, EXP[i]]));
  function encodeBlock(data) {
    const out = new Uint8Array(data.length + nsym); out.set(data, 0);
    for (let i = 0; i < data.length; i++) { const c = out[i]; if (c) for (let j = 1; j < GEN.length; j++) out[i + j] ^= mul(GEN[j], c); }
    out.set(data, 0); return out;
  }
  function encodeInterleaved(bytes) {
    if (!bytes.length) return new Uint8Array(0);
    const blocks = []; let total = 0;
    for (let off = 0; off < bytes.length; off += maxData) { const b = encodeBlock(bytes.subarray(off, Math.min(bytes.length, off + maxData))); blocks.push(b); total += b.length; }
    const out = new Uint8Array(total), maxLen = blocks[0].length; let k = 0;
    for (let j = 0; j < maxLen; j++) for (let i = 0; i < blocks.length; i++) if (j < blocks[i].length) out[k++] = blocks[i][j];
    return out;
  }
  return { maxData, nsym, maxFix: nsym >> 1, spec: `RS(255,${maxData})`, encodeInterleaved };
}
const RS_MODES = { light: createRS256(32), medium: createRS256(50) };

function xorMask(bytes, seed) {
  let s = Math.imul((seed & 0xff) + 1, 0x9e3779b1) >>> 0;
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = bytes[i] ^ ((s >>> 24) & 0xff);
  }
  return out;
}
function maskFrame(frame) {
  const seed = crypto.randomBytes(1)[0];
  const out = new Uint8Array(1 + frame.length);
  out[0] = seed;
  out.set(xorMask(frame, seed), 1);
  return out;
}

function buildFrame(payload, { compressed, isFile, ecc, multi = null }) {
  const isMulti = !!(multi && multi.segTotal >= 2), hdrSz = isMulti ? MULTI_HDR_SIZE : HDR_SIZE;
  const hdr = new Uint8Array(hdrSz), hv = new DataView(hdr.buffer);
  hdr[0] = MAGIC_0; hdr[1] = MAGIC_1;
  hdr[2] = (compressed ? FLAG_COMP : 0) | (isFile ? FLAG_FILE : 0) | ECC_FLAGS[ecc] | (isMulti ? FLAG_MULTI : 0);
  hv.setUint32(3, payload.length, false); hv.setUint32(7, 0, false);
  if (isMulti) { hv.setUint32(11, multi.fileId >>> 0, false); hdr[15] = multi.segIndex & 0xff; hdr[16] = multi.segTotal & 0xff; }
  const crcBuf = new Uint8Array(hdrSz + payload.length); crcBuf.set(hdr, 0); crcBuf.set(payload, hdrSz);
  hv.setUint32(7, crc32(crcBuf), false);
  const frame = new Uint8Array(hdrSz + payload.length); frame.set(hdr, 0); frame.set(payload, hdrSz);
  return maskFrame(frame);
}

function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}
function resolveOutPath(outCfg, autoName) {
  if (!outCfg) return path.join(process.cwd(), autoName);
  const r = path.resolve(outCfg);
  if (fs.existsSync(r) && fs.statSync(r).isDirectory()) return path.join(r, autoName);
  if (!path.extname(r)) { fs.mkdirSync(r, { recursive: true }); return path.join(r, autoName); }
  fs.mkdirSync(path.dirname(r), { recursive: true }); return r;
}

function crc8(bytes) {
  let c = 0;
  for (let i = 0; i < bytes.length; i++) { c ^= bytes[i]; for (let k = 0; k < 8; k++) c = (c & 0x80) ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff; }
  return c;
}
function buildMetaBits(cols, dataRows, wireLen, ecc, useCal, dictId) {
  const m = dictId === 'sparse' ? (useCal ? 0x33 : 0x34) : (useCal ? 0x31 : 0x32);
  const b = new Uint8Array(5);
  b[0] = (m << 2) | ((cols >> 6) & 0x03);
  b[1] = ((cols & 0x3f) << 2) | ((dataRows >> 6) & 0x03);
  b[2] = ((dataRows & 0x3f) << 2) | ((wireLen >> 14) & 0x03);
  b[3] = (wireLen >> 6) & 0xff;
  b[4] = ((wireLen & 0x3f) << 2) | (ECC_IDS[ecc] & 0x03);
  const c = crc8(b), bits = [];
  for (let i = 0; i < 40; i++) bits.push((b[i >> 3] >> (7 - (i & 7))) & 1);
  for (let i = 0; i < 8; i++) bits.push((c >> (7 - i)) & 1);
  return bits;
}
function metaBitsToBytes(bits) {
  const out = new Uint8Array(6);
  for (let i = 0; i < 48; i++) if (bits[i]) out[i >> 3] |= 1 << (7 - (i & 7));
  return out;
}
function pickFontName(fontFamily) {
  const m = String(fontFamily || '').match(/["']([^"']+)["']/);
  return m ? m[1] : 'Microsoft YaHei';
}
function renderPngsViaSystemDrawing(jobs) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cnm-png-'));
  const jsonPath = path.join(tmpDir, 'jobs.json');
  const psPath = path.join(tmpDir, 'render.ps1');
  const psCode = `param([string]$JsonIn)
Add-Type -AssemblyName System.Drawing
$jobs = Get-Content -Raw -Encoding UTF8 $JsonIn | ConvertFrom-Json
foreach ($j in $jobs) {
  $dict = [string]$j.dict
  $cols = [int]$j.cols
  $dataRows = [int]$j.dataRows
  $cell = [int]$j.cell
  $isText = ([string]$j.header -eq 'text')
  $bd = [string]$j.border
  $useCal = [bool]$j.cal
  $isDark = ([string]$j.theme -eq 'dark')
  $calRows = if ($useCal) { [int][Math]::Ceiling(256.0 / $cols) } else { 0 }
  $Q = 6
  $B = if ($bd -eq 'none') { 0 } elseif ($bd -eq 'gray') { 1 } elseif ($isText) { 2 } else { 4 }
  $MH = if ($isText) { 0 } else { 2 }
  $SH = if ($isText) { 0 } else { 2 }
  $iw = $cols * $cell
  $gh = ($calRows + $dataRows) * $cell
  $pw = $iw + ($Q + $B) * 2
  $ph = $gh + ($Q + $B) * 2 + $MH + $SH
  $bmp = New-Object System.Drawing.Bitmap($pw, $ph, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $bgColor = if ($isDark) { [System.Drawing.Color]::Black } else { [System.Drawing.Color]::White }
  $g.Clear($bgColor)
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $fgBrush = if ($isDark) { [System.Drawing.Brushes]::White } else { [System.Drawing.Brushes]::Black }
  if ($B -gt 0) {
    $bBrush = if ($bd -eq 'gray') {
      if ($isDark) { New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(85, 98, 117)) }
      else { New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(148, 163, 184)) }
    } else { $fgBrush }
    $g.FillRectangle($bBrush, $Q, $Q, $pw - 2*$Q, $B)
    $g.FillRectangle($bBrush, $Q, $ph - $Q - $B, $pw - 2*$Q, $B)
    $g.FillRectangle($bBrush, $Q, $Q, $B, $ph - 2*$Q)
    $g.FillRectangle($bBrush, $pw - $Q - $B, $Q, $B, $ph - 2*$Q)
    if ($bd -eq 'gray') { $bBrush.Dispose() }
  }
  $ix = $Q + $B; $iy = $Q + $B; $gy = $iy
  if (-not $isText) {
    $mb = $j.metaBits
    for ($i = 0; $i -lt 48; $i++) {
      if ($mb[$i] -eq 1) {
        $sx = $ix + [int][Math]::Round((($i + 1) * $iw) / 50.0)
        $ex = $ix + [int][Math]::Round((($i + 2) * $iw) / 50.0)
        $g.FillRectangle($fgBrush, $sx, $iy, $ex - $sx, $MH)
      }
    }
    $g.FillRectangle($fgBrush, $ix, $iy + $MH, $iw, $SH)
    $gy = $iy + $MH + $SH
  }
  $style = if ([bool]$j.bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  $font = New-Object System.Drawing.Font([string]$j.font, [float][Math]::Max(10, $cell - 2), $style, [System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat
  $sf.Alignment = [System.Drawing.StringAlignment]::Center
  $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
  $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap -bor [System.Drawing.StringFormatFlags]::NoClip
  if ($useCal) {
    for ($s = 0; $s -lt 256; $s++) {
      $r = [int][Math]::Floor($s / $cols); $c = $s % $cols
      $rect = New-Object System.Drawing.RectangleF(($ix + $c * $cell), ($gy + $r * $cell), $cell, $cell)
      $g.DrawString([string]$dict[$s], $font, $fgBrush, $rect, $sf)
    }
  }
  $stream = [int[]]$j.stream
  for ($k = 0; $k -lt $stream.Length; $k++) {
    $r = $calRows + [int][Math]::Floor($k / $cols); $c = $k % $cols
    $rect = New-Object System.Drawing.RectangleF(($ix + $c * $cell), ($gy + $r * $cell), $cell, $cell)
    $g.DrawString([string]$dict[$stream[$k]], $font, $fgBrush, $rect, $sf)
  }
  $bmp.Save([string]$j.outPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $font.Dispose(); $sf.Dispose(); $g.Dispose(); $bmp.Dispose()
  Write-Output ("$pw" + "x" + "$ph")
}
`;
  try {
    fs.writeFileSync(jsonPath, JSON.stringify(jobs), 'utf8');
    fs.writeFileSync(psPath, psCode, 'utf8');
    const out = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath, '-JsonIn', jsonPath], { encoding: 'utf8' });
    return out.trim().split(/\r?\n/).filter(Boolean);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function buildStandaloneHtml(title, initCfg) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const json = JSON.stringify(initCfg).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · 256 汉字矩阵展示</title>
<style>
*{box-sizing:border-box}html,body{margin:0;padding:0;height:100vh;overflow:hidden;font-family:"Microsoft YaHei",system-ui,sans-serif;background:#fff;color:#0f172a;display:flex;flex-direction:column}
.bar{flex-shrink:0;padding:7px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12px}
.grp{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.btn,select{height:28px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;font-size:12px;cursor:pointer}
.btn.pri{background:#0d9488;border-color:#0d9488;color:#fff;font-weight:600}
.pill{padding:2px 8px;border-radius:999px;background:#f0fdfa;border:1px solid #99f6e4;color:#0f766e;font-family:Consolas,monospace;font-size:11.5px}
.stage{flex:1;min-height:0;overflow:auto;display:flex;align-items:center;justify-content:center;background:#fff}
canvas{display:block;max-width:none;max-height:none;width:auto;height:auto;margin:auto;cursor:pointer}
body.dark,body.dark .stage{background:#000;color:#e2e8f0}
body.dark .bar{background:#0f172a;border-bottom-color:#1e293b}
body.dark .btn,body.dark select{background:#1e293b;border-color:#334155;color:#e2e8f0}
body.dark .btn.pri{background:#0d9488;border-color:#0d9488;color:#fff}
body.dark .pill{background:#134e4a;border-color:#0f766e;color:#99f6e4}
body.zen .bar{display:none!important}
.toast{position:fixed;left:50%;bottom:10px;transform:translateX(-50%);padding:4px 10px;border-radius:999px;background:rgba(15,23,42,.85);color:#fff;font-size:11px;opacity:0;pointer-events:none;transition:opacity .2s}
.toast.show{opacity:1}
</style></head><body class="${initCfg.theme === 'dark' ? 'dark' : ''}">
<div class="bar">
  <div class="grp"><strong>${esc(title)}</strong><span class="pill" id="info">-</span></div>
  <div class="grp">
    <select id="selDict"><option value="std">标准 4~10画</option><option value="sparse">少笔画 1~7画</option></select>
    <select id="selFont">
      <option value='"Microsoft YaHei", "PingFang SC", sans-serif'>微软雅黑</option>
      <option value='"SimHei", "Heiti SC", sans-serif'>黑体</option>
      <option value='"DengXian", "PingFang SC", sans-serif'>等线</option>
    </select>
    <select id="selCell"><option value="12">12px</option><option value="13">13px</option><option value="14">14px</option><option value="16">16px</option><option value="18">18px</option><option value="20">20px</option><option value="24">24px</option></select>
    <label style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="chkBold">加粗</label>
    <select id="selHdr"><option value="bar">条码头</option><option value="text">纯文本头</option></select>
    <select id="selBorder"><option value="black">黑框</option><option value="gray">1px浅灰</option><option value="none">无边框</option></select>
    <select id="selTheme"><option value="light">白底黑字</option><option value="dark">黑底白字</option></select>
    <label style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="chkCal">校准行</label>
    <button class="btn" id="btnPrev">◀</button><span class="pill" id="pgLbl">1/1</span><button class="btn" id="btnNext">▶</button>
    <button class="btn" id="btnSave">下载 PNG</button>
    <button class="btn pri" id="btnZen">全屏 (F)</button>
  </div>
</div>
<div class="stage" id="stage"><canvas id="cv"></canvas></div>
<div class="toast" id="toast"></div>
<script>
const CFG = ${json};
const DICT_STD = ${JSON.stringify(HANZI_DICT)};
const DICT_SPARSE = ${JSON.stringify(HANZI_DICT_SPARSE)};
const CRC_T = new Uint32Array(256).map((_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(b){let c=0xffffffff;for(let i=0;i<b.length;i++)c=CRC_T[(c^b[i])&0xff]^(c>>>8);return(c^0xffffffff)>>>0;}
function crc8(b){let c=0;for(let i=0;i<b.length;i++){c^=b[i];for(let k=0;k<8;k++)c=(c&0x80)?((c<<1)^0x07)&0xff:(c<<1)&0xff;}return c;}
function createRS(nsym){const maxD=255-nsym,E=new Uint8Array(510),L=new Uint8Array(256);let x=1;for(let i=0;i<255;i++){E[i]=x;L[x]=i;x<<=1;if(x&256)x^=0x11d;}for(let i=255;i<510;i++)E[i]=E[i-255];const m=(a,b)=>a&&b?E[L[a]+L[b]]:0;const pm=(p,q)=>{const r=new Uint8Array(p.length+q.length-1);for(let j=0;j<q.length;j++)if(q[j])for(let i=0;i<p.length;i++)if(p[i])r[i+j]^=m(p[i],q[j]);return r;};let G=new Uint8Array([1]);for(let i=0;i<nsym;i++)G=pm(G,new Uint8Array([1,E[i]]));return{maxD,nsym,enc(by){if(!by.length)return new Uint8Array(0);const bs=[];let t=0;for(let o=0;o<by.length;o+=maxD){const d=by.subarray(o,Math.min(by.length,o+maxD)),w=new Uint8Array(d.length+nsym);w.set(d);for(let i=0;i<d.length;i++){const c=w[i];if(c)for(let j=1;j<G.length;j++)w[i+j]^=m(G[j],c);}w.set(d);bs.push(w);t+=w.length;}const out=new Uint8Array(t),ml=bs[0].length;let k=0;for(let j=0;j<ml;j++)for(let i=0;i<bs.length;i++)if(j<bs[i].length)out[k++]=bs[i][j];return out;}};}
const RS={light:createRS(32),medium:createRS(50)};
const ECC_FLAGS={none:0,light:4,medium:8},ECC_IDS={none:0,light:1,medium:2};
const bin=atob(CFG.payloadB64),payload=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)payload[i]=bin.charCodeAt(i);
function randByte(){if(typeof crypto!=='undefined'&&crypto.getRandomValues){const a=new Uint8Array(1);crypto.getRandomValues(a);return a[0];}return Math.floor(Math.random()*256)&255;}
function maskFrame(f){const sd=randByte(),o=new Uint8Array(1+f.length);let s=Math.imul(sd+1,0x9e3779b1)>>>0;o[0]=sd;for(let i=0;i<f.length;i++){s=(Math.imul(s,1664525)+1013904223)>>>0;o[i+1]=f[i]^((s>>>24)&255);}return o;}
function buildFrame(seg,multi){const hs=multi?17:11,h=new Uint8Array(hs),v=new DataView(h.buffer);h[0]=0x48;h[1]=0x43;h[2]=(CFG.compressed?1:0)|(CFG.isFile?2:0)|ECC_FLAGS[CFG.ecc]|(multi?32:0);v.setUint32(3,seg.length,false);if(multi){v.setUint32(11,multi.id>>>0,false);h[15]=multi.i;h[16]=multi.n;}const cb=new Uint8Array(hs+seg.length);cb.set(h);cb.set(seg,hs);v.setUint32(7,crc32(cb),false);cb.set(h);return maskFrame(cb);}
function metaBits(cols,rows,len,useCal,dictId){const m=dictId==='sparse'?(useCal?0x33:0x34):(useCal?0x31:0x32);const b=new Uint8Array(5);b[0]=(m<<2)|((cols>>6)&3);b[1]=((cols&63)<<2)|((rows>>6)&3);b[2]=((rows&63)<<2)|((len>>14)&3);b[3]=(len>>6)&255;b[4]=((len&63)<<2)|ECC_IDS[CFG.ecc];const c=crc8(b),o=new Uint8Array(48);for(let i=0;i<40;i++)o[i]=(b[i>>3]>>(7-(i&7)))&1;for(let i=0;i<8;i++)o[40+i]=(c>>(7-i))&1;return o;}
function mbToBytes(bits){const o=new Uint8Array(6);for(let i=0;i<48;i++)if(bits[i])o[i>>3]|=1<<(7-(i&7));return o;}
const selDict=document.getElementById('selDict'),selFont=document.getElementById('selFont'),selCell=document.getElementById('selCell'),chkBold=document.getElementById('chkBold'),selHdr=document.getElementById('selHdr'),selBorder=document.getElementById('selBorder'),selTheme=document.getElementById('selTheme'),chkCal=document.getElementById('chkCal'),cv=document.getElementById('cv'),st=document.getElementById('stage'),toast=document.getElementById('toast');
selDict.value=CFG.dict==='sparse'?'sparse':'std';
selFont.value=CFG.fontFamily;
if(!selFont.value){const fOpt=document.createElement('option');fOpt.value=CFG.fontFamily||'"Microsoft YaHei", sans-serif';fOpt.textContent=(String(fOpt.value).match(/["']([^"']+)["']/)||[0,'默认字体'])[1];selFont.insertBefore(fOpt,selFont.firstChild);selFont.value=fOpt.value;}
selCell.value=String(CFG.cellSize);
if(!selCell.value){const cOpt=document.createElement('option');cOpt.value=String(Number(CFG.cellSize)||16);cOpt.textContent=cOpt.value+'px';selCell.appendChild(cOpt);selCell.value=cOpt.value;}
chkBold.checked=!!CFG.bold;selHdr.value=CFG.header==='text'?'text':'bar';selBorder.value=(CFG.border==='gray'||CFG.border==='none')?CFG.border:'black';selTheme.value=CFG.theme==='dark'?'dark':'light';chkCal.checked=CFG.cal!==false;
let pages=[],pi=0,tt=null;function tip(s){toast.textContent=s;toast.classList.add('show');clearTimeout(tt);tt=setTimeout(()=>toast.classList.remove('show'),1200);}
const bwOf=(bd,isT)=>bd==='none'?0:(bd==='gray'?1:(isT?2:4));
function rebuild(){
  const cell=Number(selCell.value)||16,rs=CFG.ecc==='none'?null:RS[CFG.ecc],isText=selHdr.value==='text',useCal=chkCal.checked,Q=6,B=bwOf(selBorder.value,isText),MH=isText?0:2,SH=isText?0:2,HL=isText?6:0;
  const cols=CFG.cols==='auto'?Math.max(32,Math.min(255,Math.floor((st.clientWidth-(Q+B)*2-18)/cell))):Math.max(32,Math.min(255,Number(CFG.cols)||64));
  const calR=useCal?Math.ceil(256/cols):0,maxR=CFG.maxRows>0?Math.min(255,CFG.maxRows):Math.max(1,Math.min(255,Math.floor((st.clientHeight-(Q+B)*2-MH-SH)/cell)-calR));
  const sf=buildFrame(payload,null),sw=rs?rs.enc(sf):sf,sRows=Math.ceil((HL+sw.length)/cols);
  if(sw.length<=65025&&sRows<=maxR)pages=[{w:sw,cols,rows:sRows}];
  else{const mw=Math.max(1,Math.min(65025,maxR*cols)-HL),mf=rs?Math.floor(mw/255)*rs.maxD+Math.max(0,(mw%255)-rs.nsym):mw,chunk=Math.max(16,mf-18),n=Math.ceil(payload.length/chunk),fid=crc32(payload);pages=[];for(let i=0;i<n;i++){const seg=payload.subarray(i*chunk,Math.min(payload.length,(i+1)*chunk)),f=buildFrame(seg,{id:fid,i,n}),w=rs?rs.enc(f):f;pages.push({w,cols,rows:Math.ceil((HL+w.length)/cols)});}}
  draw(Math.min(pi,pages.length-1));
}
function draw(idx){
  pi=Math.max(0,Math.min(pages.length-1,idx));const p=pages[pi],cell=Number(selCell.value)||16,isText=selHdr.value==='text',bd=selBorder.value,useCal=chkCal.checked,calR=useCal?Math.ceil(256/p.cols):0,Q=6,B=bwOf(bd,isText),MH=isText?0:2,SH=isText?0:2;
  const iw=p.cols*cell,gh=(calR+p.rows)*cell,pw=iw+(Q+B)*2,ph=gh+(Q+B)*2+MH+SH;cv.width=pw;cv.height=ph;
  const isDark=selTheme.value==='dark';document.body.classList.toggle('dark',isDark);
  const c=cv.getContext('2d');c.fillStyle=isDark?'#000':'#fff';c.fillRect(0,0,pw,ph);
  if(B>0){c.fillStyle=bd==='gray'?(isDark?'#556275':'#94a3b8'):(isDark?'#fff':'#000');c.fillRect(Q,Q,pw-2*Q,B);c.fillRect(Q,ph-Q-B,pw-2*Q,B);c.fillRect(Q,Q,B,ph-2*Q);c.fillRect(pw-Q-B,Q,B,ph-2*Q);}
  c.fillStyle=isDark?'#fff':'#000';
  const ix=Q+B,iy=Q+B,dk=selDict.value==='sparse'?'sparse':'std',DICT=dk==='sparse'?DICT_SPARSE:DICT_STD,mb=metaBits(p.cols,p.rows,p.w.length,useCal,dk);let gy=iy;
  if(!isText){for(let i=0;i<48;i++)if(mb[i]){const sx=ix+Math.round((i+1)*iw/50),ex=ix+Math.round((i+2)*iw/50);c.fillRect(sx,iy,ex-sx,MH);}c.fillRect(ix,iy+MH,iw,SH);gy=iy+MH+SH;}
  c.font=(chkBold.checked?'bold ':'')+Math.max(10,cell-2)+'px '+(selFont.value||CFG.fontFamily||'"Microsoft YaHei", sans-serif');c.textAlign='center';c.textBaseline='middle';
  if(useCal)for(let s=0;s<256;s++)c.fillText(DICT[s],ix+(s%p.cols)*cell+cell/2,gy+Math.floor(s/p.cols)*cell+cell/2+0.5);
  const stream=isText?new Uint8Array(6+p.w.length):p.w;if(isText){stream.set(mbToBytes(mb),0);stream.set(p.w,6);}
  for(let k=0;k<stream.length;k++)c.fillText(DICT[stream[k]],ix+(k%p.cols)*cell+cell/2,gy+(calR+Math.floor(k/p.cols))*cell+cell/2+0.5);
  document.getElementById('pgLbl').textContent=(pi+1)+' / '+pages.length;
  document.getElementById('info').textContent=p.cols+'×'+p.rows+' · '+p.w.length+'字 · '+pw+'×'+ph+'px';
}
const toggleZen=on=>{document.body.classList.toggle('zen',!!on);rebuild();if(on)tip('全屏 1:1 · ←/→/滚轮 翻页 · 点击/ESC 退出');};
document.getElementById('btnZen').onclick=()=>toggleZen(true);cv.onclick=()=>toggleZen(!document.body.classList.contains('zen'));
document.getElementById('btnPrev').onclick=()=>draw(pi-1);document.getElementById('btnNext').onclick=()=>draw(pi+1);
document.getElementById('btnSave').onclick=()=>{const a=document.createElement('a');a.download='${esc(title)}'+(pages.length>1?'_p'+(pi+1):'')+'.png';a.href=cv.toDataURL('image/png');a.click();};
[selDict,selFont,selCell,chkBold,selHdr,selBorder,selTheme,chkCal].forEach(el=>el.onchange=rebuild);
let rt=null;window.onresize=()=>{clearTimeout(rt);rt=setTimeout(rebuild,120);};
let wl=0;st.addEventListener('wheel',e=>{if(!document.body.classList.contains('zen')||pages.length<=1||e.ctrlKey||st.scrollHeight>st.clientHeight+2||Math.abs(e.deltaY)<4)return;e.preventDefault();const n=Date.now();if(n-wl<220)return;const nx=pi+(e.deltaY>0?1:-1);if(nx<0||nx>=pages.length)return;wl=n;draw(nx);tip('第 '+(nx+1)+' / '+pages.length+' 帧');},{passive:false});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.body.classList.contains('zen'))toggleZen(false);else if(e.key==='f'||e.key==='F')toggleZen(!document.body.classList.contains('zen'));else if(pages.length>1&&(e.key==='ArrowRight'||e.key==='PageDown'))draw(pi+1);else if(pages.length>1&&(e.key==='ArrowLeft'||e.key==='PageUp'))draw(pi-1);});
rebuild();
</script></body></html>`;
}

function main() {
  const args = process.argv.slice(2);
  let inputArg = '', outOverride = '', textArg = null, eccOpt = CFG.ecc, colsOpt = CFG.cols, cellOpt = Number(CFG.cellSize) || 16;
  let dictOpt = String(CFG.dict || 'std').toLowerCase(), boldOpt = !!CFG.bold, headerOpt = String(CFG.header || 'bar').toLowerCase(), borderOpt = String(CFG.border || 'black').toLowerCase(), calOpt = CFG.cal !== false, themeOpt = String(CFG.theme || 'light').toLowerCase(), maxRowsOpt = Math.max(0, Math.floor(Number(CFG.maxRows) || 0)), compOpt = !!CFG.compress, maxWOpt = Math.max(400, Math.floor(Number(CFG.pngMaxWidth) || 1900)), maxHOpt = Math.max(240, Math.floor(Number(CFG.pngMaxHeight) || 900)), debugOpt = !!CFG.debug;
  let exportTxtOpt = true, exportHtmlOpt = true, exportPngOpt = true;
  if (userCfg.outputs !== undefined && userCfg.outputs !== null) {
    const p = parseOutputsList(userCfg.outputs);
    if (p.error) { console.error(`错误: ${p.error}`); process.exit(1); }
    exportTxtOpt = p.set.has('txt'); exportHtmlOpt = p.set.has('html'); exportPngOpt = p.set.has('png');
  } else {
    exportPngOpt = CFG.exportPng !== false;
    exportTxtOpt = CFG.exportTxt !== false;
    exportHtmlOpt = CFG.exportHtml !== false;
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '-o' || a === '--out') && args[i + 1]) outOverride = args[++i];
    else if ((a === '-t' || a === '--text') && i + 1 < args.length) textArg = args[++i];
    else if (a === '--dict' && args[i + 1]) dictOpt = args[++i].toLowerCase();
    else if (a === '--ecc' && args[i + 1]) eccOpt = args[++i].toLowerCase();
    else if (a === '--cols' && args[i + 1]) colsOpt = args[++i];
    else if (a === '--cell' && args[i + 1]) cellOpt = Number(args[++i]) || 16;
    else if (a === '--header' && args[i + 1]) headerOpt = args[++i].toLowerCase();
    else if (a === '--border' && args[i + 1]) borderOpt = args[++i].toLowerCase();
    else if (a === '--theme' && args[i + 1]) themeOpt = args[++i].toLowerCase();
    else if (a === '--no-cal') calOpt = false;
    else if (a === '--max-rows' && args[i + 1]) maxRowsOpt = Math.max(0, Math.floor(Number(args[++i]) || 0));
    else if (a === '--bold') boldOpt = true;
    else if (a === '--no-comp') compOpt = false;
    else if (a === '--outputs' && args[i + 1]) {
      const p = parseOutputsList(args[++i]);
      if (p.error) { console.error(`错误: ${p.error}`); process.exit(1); }
      exportTxtOpt = p.set.has('txt'); exportHtmlOpt = p.set.has('html'); exportPngOpt = p.set.has('png');
    }
    else if (a === '--png') exportPngOpt = true;
    else if (a === '--no-png') exportPngOpt = false;
    else if (a === '--html') exportHtmlOpt = true;
    else if (a === '--no-html') exportHtmlOpt = false;
    else if (a === '--txt') exportTxtOpt = true;
    else if (a === '--no-txt') exportTxtOpt = false;
    else if (a === '--max-w' && args[i + 1]) maxWOpt = Math.max(400, Math.floor(Number(args[++i]) || 1900));
    else if (a === '--max-h' && args[i + 1]) maxHOpt = Math.max(240, Math.floor(Number(args[++i]) || 900));
    else if (a === '--debug') debugOpt = true;
    else if (a === '-h' || a === '--help') {
      console.log('用法: node server.js <文件路径> | -t "<文本>" [--dict std|sparse] [--ecc light|medium|none] [--cell 16] [--cols auto|<32..255>] [--header bar|text] [--border black|gray|none] [--theme light|dark] [--outputs txt,html,png] [--no-cal] [--max-rows 0] [--max-w 1900] [--max-h 900] [--bold] [--no-comp] [--no-png] [--no-html] [--no-txt] [--debug]');
      process.exit(0);
    } else if (!inputArg) inputArg = a;
  }
  if (!DICTS[dictOpt]) { console.error(`错误: dict 必须是 std/sparse`); process.exit(1); }
  if (!ECC_LABELS[eccOpt]) { console.error(`错误: ecc 必须是 none/light/medium`); process.exit(1); }
  if (borderOpt !== 'black' && borderOpt !== 'gray' && borderOpt !== 'none') { console.error(`错误: border 必须是 black/gray/none`); process.exit(1); }
  if (themeOpt !== 'light' && themeOpt !== 'dark') { console.error(`错误: theme 必须是 light/dark`); process.exit(1); }
  if (!exportTxtOpt && !exportHtmlOpt && !exportPngOpt) { console.error(`错误: 至少需要启用一种产物 (txt/html/png)`); process.exit(1); }

  let rawBytes, isFile = false, baseName = 'text';
  if (textArg !== null) rawBytes = Buffer.from(textArg, 'utf8');
  else if (inputArg === '-') rawBytes = fs.readFileSync(0);
  else if (inputArg) {
    const ip = path.resolve(inputArg);
    if (!fs.existsSync(ip) || !fs.statSync(ip).isFile()) { console.error(`错误: 文件不存在 -> ${ip}`); process.exit(1); }
    isFile = true; baseName = path.basename(ip); rawBytes = fs.readFileSync(ip);
  } else { console.log('用法: node server.js <文件路径> | -t "<文本>"'); process.exit(1); }

  let packed;
  if (isFile) {
    const nb = Buffer.from(baseName, 'utf8');
    packed = new Uint8Array(2 + nb.length + rawBytes.length);
    new DataView(packed.buffer).setUint16(0, nb.length, false);
    packed.set(nb, 2); packed.set(rawBytes, 2 + nb.length);
  } else packed = new Uint8Array(rawBytes);

  let payload = packed, compressed = false;
  if (compOpt) {
    const comp = zlib.deflateRawSync(packed, { level: 9 });
    if (comp.length < packed.length) { payload = new Uint8Array(comp); compressed = true; }
  }

  // 统一输出目录：<输出根目录>/<原文件名去扩展名>/（包含 1.png..n.png、_cnm.html、_cnm.txt）
  const outCfg = outOverride || CFG.output || '';
  const autoHtml = CFG.includeSpecInName ? `${baseName}.${eccOpt}_cnm.html` : `${baseName}_cnm.html`;
  const stem = path.parse(baseName).name || baseName;
  let outDir, htmlPath;
  if (outCfg && path.extname(outCfg)) {
    htmlPath = path.resolve(outCfg);
    outDir = path.dirname(htmlPath);
  } else {
    const baseDir = outCfg ? path.resolve(outCfg) : process.cwd();
    outDir = path.join(baseDir, stem);
    if (fs.existsSync(outDir) && !fs.statSync(outDir).isDirectory()) outDir = path.join(baseDir, `${stem}_out`);
    htmlPath = path.join(outDir, autoHtml);
  }
  fs.mkdirSync(outDir, { recursive: true });
  let html = '';
  if (exportHtmlOpt) {
    html = buildStandaloneHtml(baseName, {
      payloadB64: Buffer.from(payload).toString('base64'),
      compressed, isFile, dict: dictOpt, ecc: eccOpt, cols: colsOpt, cellSize: cellOpt,
      fontFamily: CFG.fontFamily, bold: boldOpt, header: headerOpt === 'text' ? 'text' : 'bar', border: borderOpt, cal: calOpt, theme: themeOpt, maxRows: maxRowsOpt,
    });
    fs.writeFileSync(htmlPath, html, 'utf8');
  }

  const pngPaths = [];
  let pngDims = [], pngDir = outDir;
  if (exportPngOpt && process.platform === 'win32') {
    const rs = eccOpt !== 'none' ? RS_MODES[eccOpt] : null;
    const isText = headerOpt === 'text', hdrLen = isText ? 6 : 0;
    const Q = 6, B = borderOpt === 'none' ? 0 : (borderOpt === 'gray' ? 1 : (isText ? 2 : 4));
    const padX = (Q + B) * 2, padY = padX + (isText ? 0 : 4);
    const sFrame = buildFrame(payload, { compressed, isFile, ecc: eccOpt });
    const sWire = rs ? rs.encodeInterleaved(sFrame) : sFrame;
    const fitCols = Math.max(32, Math.min(255, Math.floor((maxWOpt - padX) / cellOpt)));
    const cols = colsOpt === 'auto'
      ? Math.max(32, Math.min(fitCols, Math.ceil(Math.sqrt((hdrLen + sWire.length) * 1.75))))
      : Math.max(32, Math.min(255, Math.floor(Number(colsOpt) || 64)));
    const calRows = calOpt ? Math.ceil(256 / cols) : 0;
    const maxR = maxRowsOpt > 0
      ? Math.min(255, maxRowsOpt)
      : Math.max(1, Math.min(255, Math.floor((maxHOpt - padY) / cellOpt) - calRows));
    const sRows = Math.ceil((hdrLen + sWire.length) / cols);
    let pages;
    if (sWire.length <= 65025 && sRows <= maxR) {
      pages = [{ w: sWire, cols, rows: sRows }];
    } else {
      const pageCols = colsOpt === 'auto' ? fitCols : cols;
      const pageCalRows = calOpt ? Math.ceil(256 / pageCols) : 0;
      const pageMaxR = maxRowsOpt > 0
        ? Math.min(255, maxRowsOpt)
        : Math.max(1, Math.min(255, Math.floor((maxHOpt - padY) / cellOpt) - pageCalRows));
      const mw = Math.max(1, Math.min(65025, pageMaxR * pageCols) - hdrLen);
      const mf = rs ? Math.floor(mw / 255) * rs.maxData + Math.max(0, (mw % 255) - rs.nsym) : mw;
      const chunk = Math.max(16, mf - MULTI_HDR_SIZE - 1);
      const segTotal = Math.ceil(payload.length / chunk);
      const fileId = crc32(payload);
      pages = [];
      for (let i = 0; i < segTotal; i++) {
        const seg = payload.subarray(i * chunk, Math.min(payload.length, (i + 1) * chunk));
        const f = buildFrame(seg, { compressed, isFile, ecc: eccOpt, multi: { fileId, segIndex: i, segTotal } });
        const w = rs ? rs.encodeInterleaved(f) : f;
        pages.push({ w, cols: pageCols, rows: Math.ceil((hdrLen + w.length) / pageCols) });
      }
    }
    const fontName = pickFontName(CFG.fontFamily), dStr = DICTS[dictOpt];
    const jobs = pages.map((pg, idx) => {
      const mb = buildMetaBits(pg.cols, pg.rows, pg.w.length, eccOpt, calOpt, dictOpt);
      const stream = isText ? [...metaBitsToBytes(mb), ...pg.w] : [...pg.w];
      const outPath = path.join(pngDir, `${idx + 1}.png`);
      pngPaths.push(outPath);
      return { dict: dStr, cols: pg.cols, dataRows: pg.rows, cell: cellOpt, header: headerOpt === 'text' ? 'text' : 'bar', border: borderOpt, cal: calOpt, theme: themeOpt, bold: boldOpt, font: fontName, metaBits: mb, stream, outPath };
    });
    pngDims = renderPngsViaSystemDrawing(jobs);
  } else if (exportPngOpt && debugOpt) {
    console.log('  提示: 当前非 Windows 环境，跳过直接导出 PNG（可双击 HTML 页面点击「下载 PNG」）。');
  }

  let txtPath = '';
  if (exportTxtOpt) {
    const rs = eccOpt !== 'none' ? RS_MODES[eccOpt] : null;
    const f = buildFrame(payload, { compressed, isFile, ecc: eccOpt });
    const w = rs ? rs.encodeInterleaved(f) : f;
    const dStr = DICTS[dictOpt];
    let s = ''; for (let i = 0; i < w.length; i++) s += dStr[w[i]];
    txtPath = path.join(outDir, `${baseName}_cnm.txt`);
    fs.writeFileSync(txtPath, s, 'utf8');
  }
  if (debugOpt) {
    const ratio = rawBytes.length ? ` (${((payload.length / rawBytes.length) * 100).toFixed(1)}%)` : '';
    console.log('生成成功:');
    console.log(`  输入来源: ${baseName} (${fmtBytes(rawBytes.length)}) -> 载荷 ${fmtBytes(payload.length)}${compressed ? ' 压缩' + ratio : ' 未压缩'}`);
    console.log(`  参数配置: 256 汉字(${dictOpt === 'sparse' ? '少笔画1~7画' : '标准4~10画'}) · ${ECC_LABELS[eccOpt]} · ${cellOpt}px${boldOpt ? ' 加粗' : ''} · ${headerOpt === 'text' ? '纯文本头' : '条码头'} · ${borderOpt === 'none' ? '无框' : borderOpt === 'gray' ? '1px浅灰框' : '黑框'} · ${themeOpt === 'dark' ? '黑底白字' : '白底黑字'}${calOpt ? '' : ' · 无校准行'}`);
    if (pngPaths.length) {
      console.log(`  输出 PNG (${pngPaths.length} 帧，上限 ${maxWOpt}×${maxHOpt}px): ${pngDir}\\1.png ~ ${pngPaths.length}.png`);
      for (let i = 0; i < pngPaths.length; i++) {
        const sz = fs.existsSync(pngPaths[i]) ? fmtBytes(fs.statSync(pngPaths[i]).size) : '-';
        console.log(`    [${i + 1}/${pngPaths.length}] ${path.basename(pngPaths[i])} (${pngDims[i] || '-'}px, ${sz})`);
      }
    }
    if (exportHtmlOpt) console.log(`  输出 HTML: ${htmlPath} (${fmtBytes(Buffer.byteLength(html))})`);
    if (txtPath) console.log(`  输出 TXT:  ${txtPath}`);
  }
}

main();
