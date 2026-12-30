把发码端（离线内网）**和**扫码端（外网 HTTPS）彻底解耦后，手机调用摄像头的 HTTPS 权限问题直接解决，且内网只需要 **1 个 20 KB 的本地 JS 文件**即可运行。

为了在完全离线的双端之间自动还原**原始文件名**，我们在压缩前加了一层极简封装：`[2 字节文件名长度] + [UTF-8 文件名] + [原始文件二进制]`，扫码完成后手机端会自动按原文件名触发下载。

### 一、 离线发码端（内网电脑）

目录结构极其干净，**不需要 `npm install`**：

```
sender/
├── server.js        # Node.js 零依赖服务（打包文件名 + zlib 压缩）
├── sender.html      # 播码页面（内置喷泉码编码器）
└── qrcode.min.js    # 唯一外部依赖，提前下载放同级目录
```

- `qrcode.min.js` 下载地址：`[https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js](https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js)`

#### 1. `sender/server.js`

JavaScript

```javascript
// 启动方式: node server.js ./要传输的文件.zip
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CONFIG = {
  PORT: 3000,
  TARGET_FILE: process.argv[2] || './test.bin',
};

function packAndCompress(filePath) {
  const nameBuf = Buffer.from(path.basename(filePath), 'utf8');
  const fileBuf = fs.readFileSync(filePath);

  // 封装格式: [2B 文件名长度] + [文件名] + [文件内容]
  const header = Buffer.alloc(2);
  header.writeUInt16BE(nameBuf.length, 0);
  const raw = Buffer.concat([header, nameBuf, fileBuf]);

  const compressed = zlib.deflateRawSync(raw, { level: 9 });
  if (compressed.length < raw.length) {
    console.log(`[压缩生效] ${raw.length}B -> ${compressed.length}B (${((compressed.length / raw.length) * 100).toFixed(1)}%)`);
    return { buf: compressed, isCompressed: true };
  }
  console.log(`[跳过压缩] 保持原始大小 ${raw.length}B`);
  return { buf: raw, isCompressed: false };
}

const payload = packAndCompress(CONFIG.TARGET_FILE);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };

http.createServer((req, res) => {
  if (req.url === '/api/payload') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'X-Compressed': payload.isCompressed ? '1' : '0',
    });
    return res.end(payload.buf);
  }
  const filePath = path.join(__dirname, req.url === '/' ? 'sender.html' : req.url);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    return fs.createReadStream(filePath).pipe(res);
  }
  res.writeHead(404).end('Not Found');
}).listen(CONFIG.PORT, () => console.log(`发码端已启动: http://localhost:${CONFIG.PORT}`));
```

#### 2. `sender/sender.html`

HTML

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>离线动态发码端</title>
<style>
body { margin: 0; font-family: system-ui, sans-serif; background: #111; color: #eee; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; }
.box { background: #fff; padding: 20px; border-radius: 12px; display: flex; }
.bar { margin-top: 16px; display: flex; gap: 14px; align-items: center; font-size: 14px; }
.btn { padding: 6px 14px; border: none; border-radius: 6px; background: #2563eb; color: #fff; cursor: pointer; }
.stat { color: #9ca3af; font-family: monospace; margin-top: 8px; }
</style>
</head>
<body>
<div class="box"><canvas id="qr"></canvas></div>
<div class="bar">
  <button id="toggle" class="btn">⏸ 暂停</button>
  <label>FPS: <input id="fps" type="range" min="2" max="20" value="10"> <span id="fpsVal">10</span></label>
  <label>单片字节: <input id="bs" type="number" value="400" step="50" style="width:64px"></label>
  <button id="apply" class="btn">应用</button>
</div>
<div id="stat" class="stat">加载中...</div>

<script src="./qrcode.min.js"></script>
<script>
const CONFIG = {
  MAGIC_0: 0x51, MAGIC_1: 0x52, HEADER_SIZE: 19,
  BLOCK_SIZE: 400, FPS: 10, CANVAS_SIZE: 480, QUIET_ZONE: 4
};

// --- 喷泉码与 CRC32 核心 ---
function mulberry32(seed) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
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
function pickBlockIndices(dropId, K) {
  if (dropId < K) return [dropId];
  const rng = mulberry32(dropId + 1), r = rng();
  let deg = r < 0.1 ? 1 : r < 0.55 ? 2 : r < 0.8 ? 3 : r < 0.92 ? 4 : Math.min(K, Math.max(5, Math.floor(K * 0.15)));
  const set = new Set();
  while (set.size < deg) set.add(Math.floor(rng() * K));
  return Array.from(set);
}
class FountainEncoder {
  constructor(data, blockSize, isCompressed) {
    this.data = data; this.blockSize = blockSize; this.isCompressed = isCompressed;
    this.totalBlocks = Math.ceil(data.length / blockSize); this.dropId = 0;
  }
  nextFrame() {
    const id = this.dropId++, indices = pickBlockIndices(id, this.totalBlocks);
    const payload = new Uint8Array(this.blockSize);
    for (const idx of indices) {
      const s = idx * this.blockSize, e = Math.min(s + this.blockSize, this.data.length);
      for (let i = 0; i < e - s; i++) payload[i] ^= this.data[s + i];
    }
    const frame = new Uint8Array(CONFIG.HEADER_SIZE + this.blockSize);
    const v = new DataView(frame.buffer);
    frame[0] = CONFIG.MAGIC_0; frame[1] = CONFIG.MAGIC_1; frame[2] = this.isCompressed ? 1 : 0;
    v.setUint16(3, this.totalBlocks, false); v.setUint16(5, this.blockSize, false);
    v.setUint32(7, this.data.length, false); v.setUint32(11, id, false);
    frame.set(payload, CONFIG.HEADER_SIZE);
    v.setUint32(15, 0, false); v.setUint32(15, crc32(frame), false);
    return frame;
  }
}

// --- 渲染控制 ---
const canvas = document.getElementById('qr'), ctx = canvas.getContext('2d');
canvas.width = canvas.height = CONFIG.CANVAS_SIZE;
let rawData, isCompressed, encoder, timer, running = true;

function drawQR(frame) {
  let latin1 = '';
  for (let i = 0; i < frame.length; i++) latin1 += String.fromCharCode(frame[i]);
  const qr = qrcode(0, 'L');
  qr.addData(latin1, 'Byte');
  qr.make();

  const count = qr.getModuleCount(), total = count + CONFIG.QUIET_ZONE * 2;
  const cell = CONFIG.CANVAS_SIZE / total;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, CONFIG.CANVAS_SIZE, CONFIG.CANVAS_SIZE);
  ctx.fillStyle = '#000';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + CONFIG.QUIET_ZONE) * cell, (r + CONFIG.QUIET_ZONE) * cell, Math.ceil(cell), Math.ceil(cell));
    }
  }
}

function startLoop() {
  clearInterval(timer);
  timer = setInterval(() => {
    if (!running || !encoder) return;
    const frame = encoder.nextFrame();
    drawQR(frame);
    document.getElementById('stat').textContent = `总分片: ${encoder.totalBlocks} | 当前水滴 #${encoder.dropId} | 载荷: ${rawData.length}B`;
  }, 1000 / CONFIG.FPS);
}

fetch('/api/payload').then(async res => {
  isCompressed = res.headers.get('X-Compressed') === '1';
  rawData = new Uint8Array(await res.arrayBuffer());
  encoder = new FountainEncoder(rawData, CONFIG.BLOCK_SIZE, isCompressed);
  startLoop();
});

document.getElementById('toggle').onclick = e => { running = !running; e.target.textContent = running ? '⏸ 暂停' : '▶ 继续'; };
document.getElementById('fps').oninput = e => { CONFIG.FPS = +e.target.value; document.getElementById('fpsVal').textContent = CONFIG.FPS; startLoop(); };
document.getElementById('apply').onclick = () => {
  CONFIG.BLOCK_SIZE = Math.max(100, +document.getElementById('bs').value || 400);
  encoder = new FountainEncoder(rawData, CONFIG.BLOCK_SIZE, isCompressed);
};
</script>
</body>
</html>
```

### 二、 外网扫码端（单文件 `receiver.html`）

直接部署到任意支持 HTTPS 的静态托管平台（如 EdgeOne Pages、Netlify、GitHub Pages）。通过 CDN 引入 `jsQR` 和 `pako_inflate`（兼顾所有新旧手机浏览器），扫完自动解压并下载原文件：

HTML

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>动态喷泉码接收端</title>
<style>
body { margin: 0; font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; display: flex; flex-direction: column; align-items: center; padding: 16px; }
.cam { width: 100%; max-width: 420px; aspect-ratio: 1; background: #000; border-radius: 12px; overflow: hidden; position: relative; }
video { width: 100%; height: 100%; object-fit: cover; }
.prog-wrap { width: 100%; max-width: 420px; height: 14px; background: #1e293b; border-radius: 7px; overflow: hidden; margin-top: 16px; }
.prog-bar { height: 100%; width: 0%; background: #22c55e; transition: width .15s; }
.info { width: 100%; max-width: 420px; margin-top: 10px; font-size: 13px; color: #94a3b8; font-family: monospace; line-height: 1.6; }
.actions { margin-top: 16px; display: flex; gap: 12px; }
.btn { padding: 10px 18px; border: none; border-radius: 8px; background: #2563eb; color: #fff; font-size: 15px; cursor: pointer; }
.btn-ok { background: #16a34a; display: none; }
</style>
</head>
<body>
<div class="cam"><video id="vid" playsinline autoplay muted></video></div>
<div class="prog-wrap"><div id="bar" class="prog-bar"></div></div>
<div id="info" class="info">点击“开启摄像头”对准发码端屏幕</div>
<div class="actions">
  <button id="start" class="btn">📷 开启摄像头</button>
  <button id="reset" class="btn" style="background:#475569">🔄 重置</button>
  <a id="dl" class="btn btn-ok">💾 下载文件</a>
</div>
<canvas id="work" style="display:none"></canvas>

<script src="https://cdnjs.cloudflare.com/ajax/libs/jsqr/1.4.0/jsQR.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/pako/2.1.0/pako_inflate.min.js"></script>
<script>
const CONFIG = { MAGIC_0: 0x51, MAGIC_1: 0x52, HEADER_SIZE: 19, SCAN_MAX_WIDTH: 720 };

// --- 喷泉码解码与 CRC32（与发码端算法完全一致） ---
function mulberry32(seed) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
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
function pickBlockIndices(dropId, K) {
  if (dropId < K) return [dropId];
  const rng = mulberry32(dropId + 1), r = rng();
  let deg = r < 0.1 ? 1 : r < 0.55 ? 2 : r < 0.8 ? 3 : r < 0.92 ? 4 : Math.min(K, Math.max(5, Math.floor(K * 0.15)));
  const set = new Set();
  while (set.size < deg) set.add(Math.floor(rng() * K));
  return Array.from(set);
}
class FountainDecoder {
  constructor() { this.reset(); }
  reset() {
    this.totalBlocks = 0; this.blockSize = 0; this.origSize = 0; this.isCompressed = false;
    this.solved = new Map(); this.pending = []; this.seen = new Set(); this.validFrames = 0;
  }
  addFrame(frame) {
    if (frame.length < CONFIG.HEADER_SIZE || frame[0] !== CONFIG.MAGIC_0 || frame[1] !== CONFIG.MAGIC_1) return false;
    const v = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const expected = v.getUint32(15, false);
    const copy = new Uint8Array(frame); new DataView(copy.buffer).setUint32(15, 0, false);
    if (crc32(copy) !== expected) return false;

    const dropId = v.getUint32(11, false);
    if (this.seen.has(dropId)) return false;
    this.seen.add(dropId); this.validFrames++;

    if (this.totalBlocks === 0) {
      this.isCompressed = frame[2] === 1;
      this.totalBlocks = v.getUint16(3, false);
      this.blockSize = v.getUint16(5, false);
      this.origSize = v.getUint32(7, false);
    }
    const indices = new Set(pickBlockIndices(dropId, this.totalBlocks));
    const data = frame.slice(CONFIG.HEADER_SIZE, CONFIG.HEADER_SIZE + this.blockSize);
    this._peel({ indices, data });
    return true;
  }
  _peel(drop) {
    for (const idx of Array.from(drop.indices)) {
      if (this.solved.has(idx)) {
        const k = this.solved.get(idx);
        for (let i = 0; i < drop.data.length; i++) drop.data[i] ^= k[i];
        drop.indices.delete(idx);
      }
    }
    if (drop.indices.size === 1) {
      const [only] = drop.indices;
      if (!this.solved.has(only)) { this.solved.set(only, drop.data); this._cascade(); }
    } else if (drop.indices.size > 1) {
      this.pending.push(drop);
    }
  }
  _cascade() {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = this.pending.length - 1; i >= 0; i--) {
        const d = this.pending[i];
        for (const idx of Array.from(d.indices)) {
          if (this.solved.has(idx)) {
            const k = this.solved.get(idx);
            for (let j = 0; j < d.data.length; j++) d.data[j] ^= k[j];
            d.indices.delete(idx);
          }
        }
        if (d.indices.size === 0) this.pending.splice(i, 1);
        else if (d.indices.size === 1) {
          const [only] = d.indices; this.pending.splice(i, 1);
          if (!this.solved.has(only)) { this.solved.set(only, d.data); changed = true; }
        }
      }
    }
  }
  isDone() { return this.totalBlocks > 0 && this.solved.size === this.totalBlocks; }
  getResult() {
    const out = new Uint8Array(this.origSize);
    for (let i = 0; i < this.totalBlocks; i++) {
      const b = this.solved.get(i), s = i * this.blockSize;
      out.set(b.subarray(0, Math.min(this.blockSize, this.origSize - s)), s);
    }
    return { data: out, isCompressed: this.isCompressed };
  }
}

// --- 摄像头扫描与还原 ---
const vid = document.getElementById('vid'), work = document.getElementById('work'), ctx = work.getContext('2d', { willReadFrequently: true });
const bar = document.getElementById('bar'), info = document.getElementById('info'), dl = document.getElementById('dl');
const decoder = new FountainDecoder();
let scanning = false, startTime = 0;

function scanLoop() {
  if (!scanning) return;
  if (vid.readyState === vid.HAVE_ENOUGH_DATA) {
    const scale = Math.min(1, CONFIG.SCAN_MAX_WIDTH / vid.videoWidth);
    work.width = Math.floor(vid.videoWidth * scale);
    work.height = Math.floor(vid.videoHeight * scale);
    ctx.drawImage(vid, 0, 0, work.width, work.height);
    const img = ctx.getImageData(0, 0, work.width, work.height);
    const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });

    if (code && code.binaryData) {
      if (!startTime) startTime = performance.now();
      if (decoder.addFrame(new Uint8Array(code.binaryData))) {
        const pct = ((decoder.solved.size / decoder.totalBlocks) * 100).toFixed(1);
        bar.style.width = pct + '%';
        info.textContent = `进度: ${decoder.solved.size}/${decoder.totalBlocks} (${pct}%) | 有效帧: ${decoder.validFrames} | 缓冲: ${decoder.pending.length}`;
        if (decoder.isDone()) return finish();
      }
    }
  }
  requestAnimationFrame(scanLoop);
}

function finish() {
  scanning = false;
  const elapsed = ((performance.now() - startTime) / 1000).toFixed(1);
  const { data, isCompressed } = decoder.getResult();
  const unpacked = isCompressed ? pako.inflateRaw(data) : data;

  // 解包 [2B 文件名长度] + [文件名] + [文件内容]
  const nameLen = new DataView(unpacked.buffer, unpacked.byteOffset, 2).getUint16(0, false);
  const filename = new TextDecoder().decode(unpacked.subarray(2, 2 + nameLen));
  const fileBytes = unpacked.subarray(2 + nameLen);

  const url = URL.createObjectURL(new Blob([fileBytes]));
  dl.href = url; dl.download = filename; dl.style.display = 'inline-block';
  dl.click();
  info.textContent = `✅ 完成! 文件: ${filename} (${fileBytes.length}B) | 耗时: ${elapsed}s`;
}

document.getElementById('start').onclick = async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
  vid.srcObject = stream; scanning = true; requestAnimationFrame(scanLoop);
};
document.getElementById('reset').onclick = () => {
  decoder.reset(); startTime = 0; bar.style.width = '0%'; dl.style.display = 'none';
  info.textContent = '已重置，请对准二维码';
  if (!scanning && vid.srcObject) { scanning = true; requestAnimationFrame(scanLoop); }
};
</script>
</body>
</html>
```

### 使用方式

1. **外网**：把 `receiver.html` 放到你的静态托管站点上，手机浏览器打开即可。
2. **内网**：在 `sender/` 目录下放好 `server.js`、`sender.html` 和提前下载好的 `qrcode.min.js`，执行 `node server.js ./目标文件`，浏览器打开 `http://localhost:3000` 开始播码。
3. **调速建议**：实测时如果发现手机有效帧跳动慢，把发码端 `FPS` 降到 `6~8` 或把 `单片字节` 降到 `300`；如果手机对焦极稳，可以把 `单片字节` 拉到 `600~800` 进一步提速。