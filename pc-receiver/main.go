//go:build windows

package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func parseRegion(s string) (x, y, w, h int, ok bool, err error) {
	if s == "" {
		return 0, 0, 0, 0, false, nil
	}
	parts := strings.Split(s, ",")
	if len(parts) != 4 {
		return 0, 0, 0, 0, false, fmt.Errorf("region 格式应为 x,y,w,h")
	}
	vals := make([]int, 4)
	for i, p := range parts {
		v, e := strconv.Atoi(strings.TrimSpace(p))
		if e != nil {
			return 0, 0, 0, 0, false, fmt.Errorf("region 数值非法: %s", p)
		}
		vals[i] = v
	}
	if vals[2] < 140 || vals[3] < 140 {
		return 0, 0, 0, 0, false, fmt.Errorf("region 宽高至少需要 140px")
	}
	return vals[0], vals[1], vals[2], vals[3], true, nil
}

func uniqueSavePath(dir, name string) string {
	target := filepath.Join(dir, name)
	if _, err := os.Stat(target); os.IsNotExist(err) {
		return target
	}
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	for i := 1; i < 1000; i++ {
		cand := filepath.Join(dir, fmt.Sprintf("%s_(%d)%s", base, i, ext))
		if _, err := os.Stat(cand); os.IsNotExist(err) {
			return cand
		}
	}
	return target
}

func main() {
	EnablePerMonitorDPI()

	regionFlag := flag.String("region", "", "直接指定截屏区域 x,y,w,h（留空则弹出拖拽框选）")
	outDir := flag.String("out", ".", "接收文件保存目录")
	fps := flag.Int("fps", 20, "截屏采样帧率（建议为发码端 FPS 的 2 倍）")
	delay := flag.Int("delay", 4, "框选前倒计时秒数（方便最小化当前窗口，设为 0 立即框选）")
	fresh := flag.Bool("fresh", false, "忽略并清理历史分段缓存，从头开始")
	flag.Parse()

	if *fps < 1 {
		*fps = 1
	} else if *fps > 60 {
		*fps = 60
	}
	if *delay < 0 {
		*delay = 0
	}

	if err := os.MkdirAll(*outDir, 0755); err != nil {
		fmt.Fprintf(os.Stderr, "[错误] 无法创建输出目录: %v\n", err)
		os.Exit(1)
	}

	x, y, w, h, hasRegion, err := parseRegion(*regionFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[错误] %v\n", err)
		os.Exit(1)
	}
	if !hasRegion {
		if *delay > 0 {
			for i := *delay; i > 0; i-- {
				fmt.Printf("\r请在 %d 秒内最小化/切换到远程桌面窗口，随后将弹出框选...", i)
				time.Sleep(time.Second)
			}
			fmt.Println()
		}
		fmt.Println("请在屏幕上拖拽框选远程桌面中的 8 色矩阵区域（只需框住外圈黑框及少量白边，右键或 ESC 取消）...")
		x, y, w, h, hasRegion, err = SelectScreenRegion()
		if err != nil {
			fmt.Fprintf(os.Stderr, "[错误] 框选失败: %v\n", err)
			os.Exit(1)
		}
		if !hasRegion {
			fmt.Println("已取消。")
			return
		}
	}

	fmt.Printf("监控区域: %d,%d,%d,%d  (下次可加 -region %d,%d,%d,%d 跳过框选)\n", x, y, w, h, x, y, w, h)
	fmt.Printf("采样帧率: %d FPS | 保存目录: %s\n", *fps, *outDir)
	fmt.Println("正在等待识别 8 色矩阵...")

	cap, err := NewScreenCapturer(x, y, w, h)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[错误] 初始化截图失败: %v\n", err)
		os.Exit(1)
	}
	defer cap.Close()

	interval := time.Second / time.Duration(*fps)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	// 多段状态 + 本地缓存续传（<outDir>/.qr_cache）
	cache := newSegCache(*outDir)
	metaSegTotal := 0
	metaIsComp := false
	segDecoders := make(map[int]*FountainDecoder)
	segCompleted := make(map[int][]byte)
	segOrigSizes := make(map[int]int)
	crcRejects := 0

	if *fresh {
		cache.Clear()
	} else {
		var restored map[int][]byte
		metaSegTotal, metaIsComp, restored = cache.Load()
		if len(restored) > 0 {
			segCompleted = restored
			for idx, b := range restored {
				segOrigSizes[idx] = len(b)
			}
			fmt.Printf("[发现缓存] 已恢复 %d/%d 段（%s）；若扫到新文件将自动清理历史缓存\n",
				len(segCompleted), metaSegTotal, cache.dir)
		}
	}

	var startTime time.Time
	locked := false
	gridHint := 0
	lastStatus := ""
	lastPrint := time.Time{}

	resetSession := func(reason string) {
		if cache.Exists() || len(segCompleted) > 0 {
			fmt.Printf("\n%s\n", reason)
		}
		cache.Clear()
		metaSegTotal = 0
		metaIsComp = false
		segDecoders = make(map[int]*FountainDecoder)
		segCompleted = make(map[int][]byte)
		segOrigSizes = make(map[int]int)
		startTime = time.Time{}
		lastStatus = ""
	}

	formatSegStrip := func(active int) string {
		if metaSegTotal <= 1 {
			return ""
		}
		parts := make([]string, metaSegTotal)
		for i := 0; i < metaSegTotal; i++ {
			if _, ok := segCompleted[i]; ok {
				parts[i] = fmt.Sprintf("✓%d", i+1)
			} else if d, ok := segDecoders[i]; ok && d.TotalBlocks > 0 {
				pct := len(d.Solved) * 100 / d.TotalBlocks
				if i == active {
					parts[i] = fmt.Sprintf("▶%d:%d%%", i+1, pct)
				} else {
					parts[i] = fmt.Sprintf("%d:%d%%", i+1, pct)
				}
			} else if i == active {
				parts[i] = fmt.Sprintf("▶%d", i+1)
			} else {
				parts[i] = fmt.Sprintf("%d", i+1)
			}
		}
		return "[段: " + strings.Join(parts, "|") + "] "
	}

	nextIncomplete := func(after int) int {
		for step := 1; step <= metaSegTotal; step++ {
			idx := (after + step) % metaSegTotal
			if _, ok := segCompleted[idx]; !ok {
				return idx
			}
		}
		return -1
	}

	for range ticker.C {
		bgra := cap.Capture()
		rect, ok := DetectMatrixBounds(bgra, w, h)
		if !ok {
			if locked || time.Since(lastPrint) > 2*time.Second {
				locked = false
				fmt.Printf("\r[等待锁定] 未在选区内检测到 8 色矩阵...                    ")
				lastPrint = time.Now()
			}
			continue
		}
		if !locked {
			locked = true
			fmt.Printf("\n[已锁定矩阵] %dx%d px (相对选区 %d,%d -> %d,%d)\n",
				rect.X1-rect.X0+1, rect.Y1-rect.Y0+1, rect.X0, rect.Y0, rect.X1, rect.Y1)
		}

		frame, detectedN, ok, reason := DecodeMatrix(bgra, w, h, rect, gridHint)
		if !ok {
			if reason == "CRC 校验未通过" {
				crcRejects++
			}
			if time.Since(lastPrint) > 800*time.Millisecond {
				fmt.Printf("\r[跳过帧] %s (CRC拒=%d)        ", reason, crcRejects)
				lastPrint = time.Now()
			}
			continue
		}
		if detectedN != gridHint {
			gridHint = detectedN
			fmt.Printf("\n[识别规格] %d×%d (上限 %d B/帧)\n", gridHint, gridHint, gridMaxFrameBytes(gridHint)-headerSize)
		}

		parsed, ok := ParseFrame(frame)
		if !ok {
			crcRejects++
			continue
		}

		if startTime.IsZero() {
			startTime = time.Now()
		}
		// 若发码端换了新文件或修改了分段/压缩配置，立即清理历史缓存与进度
		isMismatch := false
		if metaSegTotal != 0 && (metaSegTotal != parsed.SegTotal || metaIsComp != parsed.IsCompressed) {
			isMismatch = true
		} else if expected, ok := segOrigSizes[parsed.SegIndex]; ok && expected != parsed.OrigSize {
			isMismatch = true
		} else if !cache.Matches(parsed) {
			isMismatch = true
		}
		if isMismatch {
			resetSession(fmt.Sprintf("[检测到新文件/配置变化] 已自动清理历史缓存（段数 %d -> %d）", metaSegTotal, parsed.SegTotal))
		}
		// 若当前是单段任务但磁盘遗留了旧的多段缓存，顺手清掉避免占空间
		if parsed.SegTotal == 1 && cache.Exists() {
			cache.Clear()
		}
		metaSegTotal = parsed.SegTotal
		metaIsComp = parsed.IsCompressed
		segOrigSizes[parsed.SegIndex] = parsed.OrigSize

		// 当前段已完成时静音提示切换下一段
		if _, done := segCompleted[parsed.SegIndex]; done {
			if time.Since(lastPrint) > 800*time.Millisecond {
				nxt := nextIncomplete(parsed.SegIndex)
				if nxt >= 0 {
					fmt.Printf("\r%s第 %d 段已完成，请切换到第 %d 段 (%d/%d)        ",
						formatSegStrip(parsed.SegIndex), parsed.SegIndex+1, nxt+1, len(segCompleted), metaSegTotal)
				}
				lastPrint = time.Now()
			}
			continue
		}

		dec, exists := segDecoders[parsed.SegIndex]
		if !exists {
			dec = NewFountainDecoder()
			segDecoders[parsed.SegIndex] = dec
		}
		if !dec.AddParsedFrame(parsed) {
			continue
		}

		elapsed := time.Since(startTime).Seconds()
		solvedBytes := 0
		for _, b := range segCompleted {
			solvedBytes += len(b)
		}
		solvedBytes += len(dec.Solved) * dec.BlockSize
		speed := 0.0
		if elapsed > 0.05 {
			speed = float64(solvedBytes) / 1024.0 / elapsed
		}
		pct := float64(len(dec.Solved)) * 100.0 / float64(dec.TotalBlocks)
		status := fmt.Sprintf("%s[进度] %d/%d (%.1f%%) | 有效帧:%d | CRC拒:%d | 缓冲:%d | %.1f KB/s",
			formatSegStrip(parsed.SegIndex), len(dec.Solved), dec.TotalBlocks, pct, dec.ValidFrames, crcRejects, len(dec.Pending), speed)
		if status != lastStatus {
			fmt.Printf("\r%s        ", status)
			lastStatus = status
			lastPrint = time.Now()
		}

		if dec.IsDone() {
			segData, err := dec.RawBytes()
			if err != nil {
				fmt.Fprintf(os.Stderr, "\n[错误] 分段组装失败: %v\n", err)
				dec.Reset()
				continue
			}
			segCompleted[parsed.SegIndex] = segData
			segOrigSizes[parsed.SegIndex] = len(segData)
			if len(segCompleted) < metaSegTotal {
				if err := cache.SaveSegment(metaSegTotal, metaIsComp, parsed.SegIndex, segData); err != nil {
					fmt.Fprintf(os.Stderr, "\n[警告] 缓存分段失败: %v\n", err)
				}
				nxt := nextIncomplete(parsed.SegIndex)
				fmt.Printf("\n%s✅ 第 %d 段完成（已缓存）！请切换到第 %d 段（已完成 %d/%d）\n",
					formatSegStrip(parsed.SegIndex), parsed.SegIndex+1, nxt+1, len(segCompleted), metaSegTotal)
				lastStatus = ""
				lastPrint = time.Now()
				continue
			}

			fmt.Println()
			totalLen := 0
			for i := 0; i < metaSegTotal; i++ {
				totalLen += len(segCompleted[i])
			}
			merged := make([]byte, 0, totalLen)
			for i := 0; i < metaSegTotal; i++ {
				merged = append(merged, segCompleted[i]...)
			}
			filename, fileBytes, err := UnpackFile(merged, metaIsComp)
			if err != nil {
				fmt.Fprintf(os.Stderr, "[错误] 解包失败: %v\n", err)
				resetSession("[已清理损坏缓存] 请重新扫描")
				continue
			}
			savePath := uniqueSavePath(*outDir, filename)
			if err := os.WriteFile(savePath, fileBytes, 0644); err != nil {
				fmt.Fprintf(os.Stderr, "[错误] 写入文件失败: %v\n", err)
				os.Exit(1)
			}
			// 全部合并保存成功后清理临时缓存目录
			cache.Clear()
			totalSec := time.Since(startTime).Seconds()
			avgSpeed := 0.0
			if totalSec > 0 {
				avgSpeed = float64(len(fileBytes)) / 1024.0 / totalSec
			}
			segInfo := ""
			if metaSegTotal > 1 {
				segInfo = fmt.Sprintf(" (%d段)", metaSegTotal)
			}
			fmt.Printf("✅ 接收完成%s! 文件: %s (%dB) | 耗时: %.2fs | 均速: %.1f KB/s\n",
				segInfo, savePath, len(fileBytes), totalSec, avgSpeed)
			return
		}
	}
}
