// 汉字矩阵（纯前端模板匹配）离线配置文件（供 node server.js 读取）
// 与 cn-char-tool.html 页面参数一一对应，改完保存即可直接生效。
module.exports = {
  // === 1. 纠错级别 ===
  // dict: 'std'（标准 4~10 画，默认不变） | 'sparse'（少笔画 1~7 画，实测 16px 两两 NCC 上限 0.636，墨量更轻）
  dict: 'std',
  // 采用精选 256 个 4~10 画高辨识简体汉字（1 字 = 1 字节）+ GF(256) RS 交织纠错
  //   'none'   -> 仅检错（CRC32，0 冗余）
  //   'light'  -> 轻度纠错（RS(255,223)，每 255 字修 16 错字，冗余约 +14.3%，推荐）
  //   'medium' -> 中度纠错（RS(255,205)，每 255 字修 25 错字，冗余约 +24.4%，抗较差压缩）
  ecc: 'light',

  // === 2. 每行列数 ===
  // 'auto' -> 固定单格像素大小，按窗口宽度自动排满（1920px 下：16px≈118列、18px≈105列）
  // 也可指定正整数 32..255
  cols: 'auto',

  // === 3. 单格像素尺寸（正方形 cell × cell px） ===
  // 14 -> 极高密度（256 字校准行仅占 2 行，推荐无损截图）
  // 16 -> 默认推荐（清晰 + 高密度，1920px 约 118 列，校准行 3 行）
  // 18 -> 清晰抗压缩
  // 20 / 24 -> 超大超稳（兼顾传统 OCR）
  cellSize: 14,

  // === 4. 字体与加粗 ===
  // 推荐无衬线等宽清晰的黑体/微软雅黑；接收端直接从顶部 256 字校准行现学字模，换字体也能直接解！
  fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "SimHei", sans-serif',
  bold: false,

  // === 4.5 外观与隐蔽性选项 ===
  // header: 'bar'（2px细条码头，跨字体最稳） | 'text'（纯文本头，去条码改用开头6个汉字存元信息）
  header: 'text',
  // border: 'black'（粗黑框，最稳） | 'gray'（1px浅灰框，低调） | 'none'（无边框，裸汉字）
  border: 'gray',
  // cal: true（顶部256字校准行，任意字体通用） | false（隐藏校准行，省2~3行，接收端需有同款字体）
  cal: false,

  // === 5. 多帧分页 ===
  // 0 -> 在生成的独立 HTML 中按当前视口高度自动分页（←/→/滚轮翻页）
  // 正整数 N -> 固定每帧最多 N 行正文
  maxRows: 0,

  // === 6. 压缩与导出 ===
  compress: true,
  exportPng: true,   // Windows 下自动调用 System.Drawing 直接生成 PNG（放到 <原文件名>/1.png..n.png）
  pngMaxWidth: 1800, // PNG 单帧目标最大宽度（px）
  pngMaxHeight: 900, // PNG 单帧目标最大高度（px）
  exportTxt: true,   // 同步导出 <原文件名>_cnm.txt（纯汉字，兼容 qr-base-cn OCR 流程）
  output: '',
  includeSpecInName: false,
  debug: false, // false -> 静默执行（不打印日志，仅报错输出）；true -> 打印生成明细与帧尺寸
};
