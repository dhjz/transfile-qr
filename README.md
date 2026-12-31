# 离线动态码文件传输工具

基于**喷泉码（LT Code）+ `CRC32` + `deflateRaw`** 的离线单向可视化文件传输方案。发码端（离线/内网）只需零依赖 Node.js，接收端支持**手机浏览器扫码**与 **Windows 远程桌面框选截屏 `.exe`** 两种方式，传输完成后自动还原**原始文件名**与内容。

![运行效果](imgs/app1.png)

## 目录结构

```text
qr/
├── run.bat                      # 拖拽任意文件到图标上即可启动发码服务
├── qr.html                      # 手机端扫码接收页（单文件，可部署至外网 HTTPS）
├── README.md
├── imgs/
│   └── app1.png                 # 运行效果截图
├── qr-single/                   # 单帧宽屏彩色矩阵（8/16/64色 + RS(255,223)，免 FPS/免接收端）
│   ├── matrix-tool.html         # 离线单文件编码 + 截图解码
│   ├── config.js / server.js / run.bat / README.md
├── qr-base/                     # OCR 友好英数字文本编码（Base32 / Base58 / Base64 + RS）
│   ├── base-tool.html           # 离线单文件编码 + 文本解码
│   ├── config.js / server.js / run.bat / README.md
├── qr-base-cn/                  # 256 汉字字典文本编码（1字=1B + 194形近归一 + RS + 可调HTML）
│   ├── cn-tool.html             # 离线单文件编码 + 解码（含字典/异常字明细弹窗）
│   ├── config.js / server.js / run.bat / README.md
├── qr-char/                     # 黑框自校准字符矩阵（7×9位图 + NCC模板匹配 + RS，免OCR零漏字）
│   ├── char-tool.html           # 离线单文件生成 + Ctrl+V 截图解码
│   ├── config.js / server.js / run.bat / README.md
├── qr-char-cn/                  # 256 汉字矩阵（系统字体 + 256字自校准 + 12×12 NCC + RS，免OCR/OCR双保险）
│   ├── cn-char-tool.html        # 离线单文件生成 + Ctrl+V 截图解码
│   ├── config.js / server.js / run.bat / README.md
├── sender/
│   ├── server.js                # 零依赖 Node.js 服务（默认端口 6699，占用自动顺延）
│   ├── sender_qr.html           # 单码 (/single) 与 2×2 QR 网格 (/qr) 发码页
│   ├── sender_color.html        # 8 色矩阵发码页 (/color)
│   ├── qrcode.min.js            # 唯一外部 JS 依赖（已本地化，~20 KB）
│   ├── sender.html              # 旧版单码页面（保留兼容）
│   └── test.bin                 # 默认测试文件（6 KB）
└── pc-receiver/
    ├── go.mod                   # Go 1.25.6，零外部依赖（纯 Win32 API）
    ├── main.go                  # 命令行入口、分段管理与进度显示
    ├── decoder.go               # 矩阵自动定位、8 色校准、喷泉码解码与解包
    ├── capture_windows.go       # DPI 感知、半暗拖拽框选覆盖层与 BitBlt 抓屏
    ├── cache.go                 # 分段本地缓存续传与自动清理
    ├── color_test.go            # 单元与端到端测试
    └── build.bat                # -trimpath -ldflags="-s -w" 一键构建脚本
```

## 子工具一览（单帧 / 文本 OCR 离线方案）

除了主目录的**动态喷泉码**大文件传输外，`qr/` 下还提供四个零依赖、纯离线（单 HTML + `node server.js` / `run.bat` 双模式）的小工具：

| 目录 | 方案 | 特点与能力 | 推荐场景 |
| --- | --- | --- | --- |
| [`qr-single/`](qr-single/README.md) | **单帧宽屏彩色矩阵** | `8/16/64` 色 + `deflate-raw` + `RS(255,223)`，单帧压缩载荷最高 **`105.2 KB`** | 一张截图还原中小型文件，最稳最快 |
| [`qr-base/`](qr-base/README.md) | **英数字 OCR 编码** | `Crockford's Base32`（默认）/ `Base58` / `Base64` + 字符/字节级 RS，输出 `_bs.txt` | 英文/数字白名单 OCR 识别、纯文本拷贝 |
| [`qr-base-cn/`](qr-base-cn/README.md) | **256 汉字字典编码** | 精选 `4~10` 画 0 形近冲突字（`1 字 = 1 字节`）+ `194` 条形近/繁体归一 + `RS(255,223/205)`，输出 `_cn.txt` 与独立可调展示页 `<原文件名>.html` | 无损 PNG 截图 + 传统 OCR（微信/QQ/Windows OCR/PaddleOCR） |
| [`qr-char/`](qr-char/README.md) | **黑框自校准字符矩阵** | 黑色定位框 + `48-bit` 元数据行 + 顶部 `32/64` 字自校准模板行（`64` 字含易辨小写+符号，密度 `+20%`）+ `7×9` 位图 + `GF(32/64)` RS，纯前端 `Ctrl+V` 截图 NCC 模板匹配解码（输出 `_ch.png`） | 彻底避免 OCR 漏字/叠字合并，直接贴截图秒解 |
| [`qr-char-cn/`](qr-char-cn/README.md) | **256 汉字矩阵** | 精选 `4~10` 画 256 字（`1 字 = 1 字节`）+ `2px` 元信息条 + 顶部 256 字自校准 + `12×12` NCC + `GF(256)` RS + 多帧拼合 | 纯中文墙外观，免 OCR 贴图直解且兼顾传统 OCR |

> **OCR 实测经验**：`qr-base-cn` 在无损 PNG（`958×757`、`2,395` 字）下配合**传统 OCR**（硬像素框对齐不漏字）可一把无损还原 **`3.4 KB` 原文件**；请尽量避免转成有损 JPG，且不要让网页端大模型一次性抄写数千个无语义随机字（易漏字/合并叠字导致 RS 全局错位）。

## 快速开始

### 1. 启动发码端

- **方式 A（推荐）**：直接将要传输的任意文件拖拽到 `run.bat` 上（双击不拖文件则默认使用 `sender\test.bin`）。
- **方式 B（命令行）**：
  ```powershell
  cd sender
  node server.js ./要传输的文件
  # 可通过环境变量指定起始端口（默认 6699，被占用时自动顺延 +1）
  $env:PORT=7000; node server.js ./要传输的文件
  ```

启动后访问以下地址：

| 地址 | 模式 | 适用场景 |
| --- | --- | --- |
| `http://localhost:6699/` | 入口导航 | 查看当前文件大小与模式链接 |
| `http://localhost:6699/single` | 单 QR 码发码 | 手机扫码（大码易扫，默认 `400B / 8 FPS`） |
| `http://localhost:6699/qr` | 2×2 QR 网格发码 | 手机四码并发扫码（建议 `150~200B / 4~6 FPS`） |
| `http://localhost:6699/color` | 8 色矩阵发码 | PC 远程桌面框选截屏（配合 `color-receiver.exe`） |
| `http://localhost:6699/qr1.html` | 本地扫码端调试页 | `localhost` 下可直接调用摄像头联调 |

### 2. 手机端扫码接收（`qr1.html`）

将单文件 `qr1.html` 部署到任意 HTTPS 静态托管平台（手机浏览器调用摄像头需要 HTTPS 或 `localhost`）：

- 支持 **`2×2 四码 / 1×1 单码`** 模式切换（中心正方形裁剪 + 十字准星 + 实时命中/耗时诊断）；
- 自动识别多段传输（默认 `400 KB/段`），实时显示已完成段并提示切换下一段；
- 参数与模式自动保存到 `localStorage`。

### 3. PC 端截屏接收（`pc-receiver/color-receiver.exe`）

双击 `pc-receiver\build.bat` 编译生成单文件 `color-receiver.exe`（零 CGO / 零外部依赖）。

```powershell
# 默认 4 秒倒计时后弹出框选覆盖层（方便最小化/切换至远程桌面窗口）
.\pc-receiver\color-receiver.exe

# 指定坐标跳过框选，并设置输出目录、采样帧率、强制清缓存
.\pc-receiver\color-receiver.exe -region 100,120,860,860 -out .\downloads -fps 30 -delay 0 -fresh
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-region` | 空（弹窗框选） | 监控区域 `x,y,w,h`（物理像素） |
| `-out` | `.` | 接收文件保存目录 |
| `-fps` | `20` | 截屏采样帧率（建议为发码端 FPS 的 2 倍） |
| `-delay` | `4` | 框选前倒计时秒数（`0` 表示立即框选） |
| `-fresh` | `false` | 忽略并清理历史分段缓存，从头开始 |

## 8 色矩阵规格参考

前端 `/color` 可直接切换矩阵规格，接收端每帧自动识别，无需重启或重编 exe：

| 矩阵规格 | 单帧载荷上限（分段 21B 头） | 画布尺寸 @ `6px` | 画布尺寸 @ `8px` | 理论速度 @ `10 FPS` |
| --- | --- | --- | --- | --- |
| `68×68` | `1,443 B` | `432×432` | `576×576` | `~14 KB/s` |
| `100×100` | `3,327 B` | `624×624` | `832×832` | `~33 KB/s` |
| `132×132` | `5,979 B` | `816×816` | `1,088×1,088` | `~58 KB/s` |
| `164×164` | `9,399 B` | `1,008×1,008` | `1,344×1,344` | `~92 KB/s` |

- 1080p 屏幕建议上限：**`132×132 @ 6px` 或 `164×164 @ 6px`**；色块像素在远程桌面有损压缩下尽量保持 `≥ 5px`（推荐 `6~8px`）；
- 控制栏支持 **`左 | 中 | 右`** 一键靠边停靠（方便并排查看终端进度）、`分段MB` 直接输入整数或选择预设（`0 / 1 / 2 / 3 / 4 / 5`）、以及可选**自动轮换**；所有参数自动持久化到 `localStorage`。

## 协议说明

- **封装格式**：`[2B 文件名长度(BigEndian)] + [UTF-8 文件名] + [原始文件内容]`，若 `deflateRaw` 后更小则自动启用压缩。
- **帧头结构**：
  - 单段（19B）：`MAGIC(0x51,0x52)` + `flags(1B, bit0=compressed, bit1=0)` + `totalBlocks(2B)` + `blockSize(2B)` + `origSize(4B)` + `dropId(4B)` + `crc32(4B)` + `payload`
  - 多段（21B）：同上且 `flags bit1=1`，第 19、20 字节依次为 `segIndex`（0-based）、`segTotal`（2..255）。
- **缓存续传**：多段任务每完成一段原子写入 `<outDir>/.qr_cache/`；重启可自动续传，扫到新文件/配置变化/单段任务/全部完成时自动清理。

## 测试与注意事项

```powershell
# 运行 Go 端单元测试（矩阵定位、动态规格、偏色校准、分段乱序还原、缓存清理）
cd pc-receiver
go test -v .
```

- 在使用 `qrcode-generator 1.4.4` + `jsQR 1.4.0` 的二维码模式下，请避免将 `单片字节` 设为 **`985..1072`**（对应 QR v23-L，存在已知解码兼容问题）。
- `sender/sender_qr.html` 与 `sender/sender_color.html` 均已修复小文件（`K <= 3`）时喷泉码选块死循环的问题。
