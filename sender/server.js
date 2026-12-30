// 启动方式: node server.js [./要传输的文件]
// 可通过环境变量 PORT 指定起始端口，默认 6699；被占用时自动顺延
// 访问地址:
//   http://localhost:<PORT>/       入口导航
//   http://localhost:<PORT>/single 手机端单 QR 码发码
//   http://localhost:<PORT>/qr     手机端 2x2 QR 网格发码
//   http://localhost:<PORT>/color  PC 端 8 色矩阵发码（配合 pc-receiver/color-receiver.exe）
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CONFIG = {
  PORT: Number(process.env.PORT) || 6699,
  TARGET_FILE: process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(__dirname, 'test.bin'),
};

function packAndCompress(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    console.error(`[错误] 目标文件不存在: ${filePath}`);
    console.error('用法: node server.js ./要传输的文件.zip');
    process.exit(1);
  }
  const filename = path.basename(filePath);
  const nameBuf = Buffer.from(filename, 'utf8');
  if (nameBuf.length > 65535) {
    console.error(`[错误] 文件名过长 (${nameBuf.length}B > 65535B)`);
    process.exit(1);
  }
  const fileBuf = fs.readFileSync(filePath);

  // 封装格式: [2B 文件名长度] + [UTF-8 文件名] + [原始文件内容]
  const header = Buffer.alloc(2);
  header.writeUInt16BE(nameBuf.length, 0);
  const raw = Buffer.concat([header, nameBuf, fileBuf]);

  const compressed = zlib.deflateRawSync(raw, { level: 9 });
  if (compressed.length < raw.length) {
    console.log(
      `[压缩生效] ${filename} (${fileBuf.length}B) | 封装 ${raw.length}B -> ${compressed.length}B (${((compressed.length / raw.length) * 100).toFixed(1)}%)`
    );
    return { buf: compressed, isCompressed: true, filename, rawSize: fileBuf.length };
  }
  console.log(
    `[跳过压缩] ${filename} (${fileBuf.length}B) | 封装保持 ${raw.length}B`
  );
  return { buf: raw, isCompressed: false, filename, rawSize: fileBuf.length };
}

const payload = packAndCompress(CONFIG.TARGET_FILE);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const QR1_FILE = path.resolve(__dirname, '..', 'qr1.html');

function renderIndexHtml() {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>离线动态发码服务</title>
<style>
body { margin: 0; font-family: system-ui, sans-serif; background: #0f172a; color: #f1f5f9; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; box-sizing: border-box; }
.card { background: #1e293b; border-radius: 14px; padding: 28px 32px; max-width: 480px; width: 100%; box-shadow: 0 10px 30px rgba(0,0,0,.35); }
h1 { margin: 0 0 8px; font-size: 20px; }
.meta { color: #94a3b8; font-family: monospace; font-size: 13px; margin-bottom: 22px; line-height: 1.6; }
.links { display: flex; flex-direction: column; gap: 12px; }
a.item { display: block; padding: 14px 16px; border-radius: 10px; background: #2563eb; color: #fff; text-decoration: none; font-weight: 600; transition: opacity .15s; }
a.item.color { background: #0d9488; }
a.item.sub { background: #334155; font-weight: 500; }
a.item:hover { opacity: .9; }
a.item small { display: block; font-weight: 400; font-size: 12px; opacity: .85; margin-top: 3px; }
</style>
</head>
<body>
<div class="card">
  <h1>离线动态发码服务</h1>
  <div class="meta">
    当前文件: ${esc(payload.filename)} (${payload.rawSize}B)<br>
    传输载荷: ${payload.buf.length}B ${payload.isCompressed ? '(已压缩)' : '(未压缩)'}
  </div>
  <div class="links">
    <a class="item" href="/single">📱 单 QR 码发码 (/single)<small>大码易扫，默认 400B / 8 FPS，支持 400KB 手动分段</small></a>
    <a class="item" href="/qr">📱 2×2 QR 网格发码 (/qr)<small>四码并发，支持与单码模式互切及 400KB 手动分段</small></a>
    <a class="item color" href="/color">🖥 8 色矩阵发码 (/color)<small>适合 PC 远程桌面框选截屏 (color-receiver.exe)</small></a>
    ${fs.existsSync(QR1_FILE) ? '<a class="item sub" href="/qr1.html">本地扫码端调试页面 (/qr1.html)<small>支持 2×2 四码 / 1×1 单码切换与多段状态提示</small></a>' : ''}
  </div>
</div>
</body>
</html>`;
}

function sendFile(res, filePath) {
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    });
    fs.createReadStream(filePath).pipe(res);
    return true;
  }
  return false;
}

const server = http.createServer((req, res) => {
  let urlPath = '/';
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad Request');
    return;
  }

  if (urlPath === '/api/payload') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': payload.buf.length,
      'X-Compressed': payload.isCompressed ? '1' : '0',
      'X-Filename': encodeURIComponent(payload.filename),
      'X-Raw-Size': String(payload.rawSize),
      'Cache-Control': 'no-store',
    });
    res.end(payload.buf);
    return;
  }

  if (urlPath === '/' || urlPath === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderIndexHtml());
    return;
  }

  if (urlPath === '/single' || urlPath === '/single/' || urlPath === '/qr' || urlPath === '/qr/') {
    if (sendFile(res, path.join(__dirname, 'sender_qr.html'))) return;
  }

  if (urlPath === '/color' || urlPath === '/color/') {
    if (sendFile(res, path.join(__dirname, 'sender_color.html'))) return;
  }

  if (urlPath === '/qr1.html' && fs.existsSync(QR1_FILE)) {
    sendFile(res, QR1_FILE);
    return;
  }

  const relPath = urlPath.replace(/^\/+/, '');
  const filePath = path.resolve(__dirname, relPath);
  if (filePath.startsWith(__dirname + path.sep) && sendFile(res, filePath)) {
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not Found');
});

function startServer(port, maxTries = 50) {
  let current = port;
  const maxPort = Math.min(65535, port + maxTries);

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && current < maxPort) {
      console.log(`[端口占用] ${current} 已被占用，尝试顺延至 ${current + 1}...`);
      current += 1;
      server.listen(current);
      return;
    }
    console.error(`[启动失败] ${err.message}`);
    process.exit(1);
  });

  server.listen(current, () => {
    console.log(`服务已启动:`);
    console.log(`  入口导航:   http://localhost:${current}/`);
    console.log(`  单QR码:     http://localhost:${current}/single`);
    console.log(`  2x2 QR码:   http://localhost:${current}/qr`);
    console.log(`  8色矩阵:    http://localhost:${current}/color`);
    if (fs.existsSync(QR1_FILE)) {
      console.log(`  本地扫码端: http://localhost:${current}/qr1.html`);
    }
  });
}

startServer(CONFIG.PORT);
