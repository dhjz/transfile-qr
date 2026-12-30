package main

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"path/filepath"
	"sort"
	"strings"
)

const (
	magic0         = 0x51
	magic1         = 0x52
	headerSize     = 19
	flagCompressed = 0x01
	flagSegmented  = 0x02

	dataRowStart = 5
	dataColStart = 2
)

// 支持的动态矩阵规格（均满足 innerCols = N-4 可被 8 整除，dataCells 可被 8 整除）
var supportedGridSizes = []int{68, 100, 132, 164}

func gridMaxFrameBytes(gridN int) int {
	return ((gridN - 7) * (gridN - 4) * 3) / 8
}

var crcTable = func() [256]uint32 {
	var t [256]uint32
	for n := 0; n < 256; n++ {
		c := uint32(n)
		for k := 0; k < 8; k++ {
			if c&1 != 0 {
				c = 0xedb88320 ^ (c >> 1)
			} else {
				c >>= 1
			}
		}
		t[n] = c
	}
	return t
}()

func crc32IEEE(buf []byte) uint32 {
	crc := uint32(0xffffffff)
	for _, b := range buf {
		crc = crcTable[(crc^uint32(b))&0xff] ^ (crc >> 8)
	}
	return crc ^ 0xffffffff
}

// 与 JS 端 mulberry32 完全一致的 PRNG
func mulberry32(seed uint32) func() float64 {
	return func() float64 {
		seed += 0x6d2b79f5
		t := seed
		t = (t ^ (t >> 15)) * (t | 1)
		t ^= t + (t^(t>>7))*(t|61)
		return float64(t^(t>>14)) / 4294967296.0
	}
}

func pickBlockIndices(dropId uint32, K int) []int {
	if int(dropId) < K && dropId < uint32(K) {
		return []int{int(dropId)}
	}
	rng := mulberry32(dropId + 1)
	r := rng()
	var deg int
	switch {
	case r < 0.1:
		deg = 1
	case r < 0.55:
		deg = 2
	case r < 0.8:
		deg = 3
	case r < 0.92:
		deg = 4
	default:
		deg = int(math.Floor(float64(K) * 0.15))
		if deg < 5 {
			deg = 5
		}
	}
	if deg > K {
		deg = K
	}
	seen := make(map[int]struct{}, deg)
	out := make([]int, 0, deg)
	for len(out) < deg {
		idx := int(math.Floor(rng() * float64(K)))
		if _, ok := seen[idx]; !ok {
			seen[idx] = struct{}{}
			out = append(out, idx)
		}
	}
	return out
}

type pendingDrop struct {
	indices map[int]struct{}
	data    []byte
}

type FountainDecoder struct {
	TotalBlocks  int
	BlockSize    int
	OrigSize     int
	IsCompressed bool
	Solved       map[int][]byte
	Pending      []pendingDrop
	Seen         map[uint32]struct{}
	ValidFrames  int
	CRCRejects   int
}

func NewFountainDecoder() *FountainDecoder {
	d := &FountainDecoder{}
	d.Reset()
	return d
}

func (d *FountainDecoder) Reset() {
	d.TotalBlocks = 0
	d.BlockSize = 0
	d.OrigSize = 0
	d.IsCompressed = false
	d.Solved = make(map[int][]byte)
	d.Pending = nil
	d.Seen = make(map[uint32]struct{})
	d.ValidFrames = 0
	d.CRCRejects = 0
}

type ParsedFrame struct {
	IsCompressed bool
	TotalBlocks  int
	BlockSize    int
	OrigSize     int
	DropId       uint32
	SegIndex     int
	SegTotal     int
	Payload      []byte
}

// ParseFrame 解析 19B 单段或 21B 分段帧并校验 CRC32
func ParseFrame(frame []byte) (*ParsedFrame, bool) {
	if len(frame) < headerSize || frame[0] != magic0 || frame[1] != magic1 {
		return nil, false
	}
	expected := binary.BigEndian.Uint32(frame[15:19])
	copyBuf := make([]byte, len(frame))
	copy(copyBuf, frame)
	binary.BigEndian.PutUint32(copyBuf[15:19], 0)
	if crc32IEEE(copyBuf) != expected {
		return nil, false
	}

	flags := frame[2]
	isComp := (flags & flagCompressed) != 0
	isSeg := (flags & flagSegmented) != 0
	hdrSize := headerSize
	if isSeg {
		hdrSize = headerSize + 2
	}
	if len(frame) < hdrSize {
		return nil, false
	}
	totalBlocks := int(binary.BigEndian.Uint16(frame[3:5]))
	blockSize := int(binary.BigEndian.Uint16(frame[5:7]))
	origSize := int(binary.BigEndian.Uint32(frame[7:11]))
	dropId := binary.BigEndian.Uint32(frame[11:15])
	segIdx, segTotal := 0, 1
	if isSeg {
		segIdx = int(frame[19])
		segTotal = int(frame[20])
	}
	if totalBlocks == 0 || blockSize == 0 || segTotal == 0 || segIdx >= segTotal || len(frame) != hdrSize+blockSize {
		return nil, false
	}
	data := make([]byte, blockSize)
	copy(data, frame[hdrSize:hdrSize+blockSize])
	return &ParsedFrame{
		IsCompressed: isComp,
		TotalBlocks:  totalBlocks,
		BlockSize:    blockSize,
		OrigSize:     origSize,
		DropId:       dropId,
		SegIndex:     segIdx,
		SegTotal:     segTotal,
		Payload:      data,
	}, true
}

func (d *FountainDecoder) AddParsedFrame(p *ParsedFrame) bool {
	// 发码端切换文件或分片大小时自动重置本段，避免混帧
	if d.TotalBlocks != 0 && (d.IsCompressed != p.IsCompressed || d.TotalBlocks != p.TotalBlocks || d.BlockSize != p.BlockSize || d.OrigSize != p.OrigSize) {
		d.Reset()
	}
	if _, ok := d.Seen[p.DropId]; ok {
		return false
	}
	d.Seen[p.DropId] = struct{}{}
	d.ValidFrames++

	if d.TotalBlocks == 0 {
		d.IsCompressed = p.IsCompressed
		d.TotalBlocks = p.TotalBlocks
		d.BlockSize = p.BlockSize
		d.OrigSize = p.OrigSize
	}

	idxList := pickBlockIndices(p.DropId, d.TotalBlocks)
	idxSet := make(map[int]struct{}, len(idxList))
	for _, idx := range idxList {
		idxSet[idx] = struct{}{}
	}
	data := make([]byte, len(p.Payload))
	copy(data, p.Payload)
	d.peel(pendingDrop{indices: idxSet, data: data})
	return true
}

func (d *FountainDecoder) AddFrame(frame []byte) bool {
	p, ok := ParseFrame(frame)
	if !ok {
		if len(frame) >= headerSize && frame[0] == magic0 && frame[1] == magic1 {
			d.CRCRejects++
		}
		return false
	}
	return d.AddParsedFrame(p)
}

func (d *FountainDecoder) peel(drop pendingDrop) {
	for idx := range drop.indices {
		if known, ok := d.Solved[idx]; ok {
			for i := range drop.data {
				drop.data[i] ^= known[i]
			}
			delete(drop.indices, idx)
		}
	}
	if len(drop.indices) == 1 {
		for only := range drop.indices {
			if _, ok := d.Solved[only]; !ok {
				d.Solved[only] = drop.data
				d.cascade()
			}
		}
	} else if len(drop.indices) > 1 {
		d.Pending = append(d.Pending, drop)
	}
}

func (d *FountainDecoder) cascade() {
	changed := true
	for changed {
		changed = false
		for i := len(d.Pending) - 1; i >= 0; i-- {
			p := &d.Pending[i]
			for idx := range p.indices {
				if known, ok := d.Solved[idx]; ok {
					for j := range p.data {
						p.data[j] ^= known[j]
					}
					delete(p.indices, idx)
				}
			}
			if len(p.indices) == 0 {
				d.Pending = append(d.Pending[:i], d.Pending[i+1:]...)
			} else if len(p.indices) == 1 {
				var only int
				for k := range p.indices {
					only = k
				}
				data := p.data
				d.Pending = append(d.Pending[:i], d.Pending[i+1:]...)
				if _, ok := d.Solved[only]; !ok {
					d.Solved[only] = data
					changed = true
				}
			}
		}
	}
}

func (d *FountainDecoder) IsDone() bool {
	return d.TotalBlocks > 0 && len(d.Solved) == d.TotalBlocks
}

func (d *FountainDecoder) RawBytes() ([]byte, error) {
	if !d.IsDone() {
		return nil, errors.New("decoding not complete")
	}
	out := make([]byte, d.OrigSize)
	for i := 0; i < d.TotalBlocks; i++ {
		b := d.Solved[i]
		s := i * d.BlockSize
		n := d.BlockSize
		if d.OrigSize-s < n {
			n = d.OrigSize - s
		}
		copy(out[s:s+n], b[:n])
	}
	return out, nil
}

func UnpackFile(data []byte, isCompressed bool) (filename string, fileBytes []byte, err error) {
	unpacked := data
	if isCompressed {
		r := flate.NewReader(bytes.NewReader(data))
		defer r.Close()
		unpacked, err = io.ReadAll(r)
		if err != nil {
			return "", nil, fmt.Errorf("inflateRaw 失败: %w", err)
		}
	}
	if len(unpacked) < 2 {
		return "", nil, errors.New("封装数据过短")
	}
	nameLen := int(binary.BigEndian.Uint16(unpacked[0:2]))
	if len(unpacked) < 2+nameLen {
		return "", nil, errors.New("文件名长度越界")
	}
	rawName := string(unpacked[2 : 2+nameLen])
	// 防止路径穿越
	cleanName := filepath.Base(strings.ReplaceAll(rawName, "\\", "/"))
	if cleanName == "" || cleanName == "." || cleanName == ".." {
		cleanName = "received.bin"
	}
	return cleanName, unpacked[2+nameLen:], nil
}

func (d *FountainDecoder) Result() (filename string, fileBytes []byte, err error) {
	out, err := d.RawBytes()
	if err != nil {
		return "", nil, err
	}
	return UnpackFile(out, d.IsCompressed)
}

// --- 8 色矩阵检测与解码 (BGRA 32-bit top-down buffer) ---

type Rect struct {
	X0, Y0, X1, Y1 int // inclusive pixel coordinates of the outer black border
	BorderPx       int // measured pixel thickness of the 1-cell black border
}

type rgbF struct {
	r, g, b float64
}

func lumAt(bgra []byte, w, x, y int) int {
	off := (y*w + x) * 4
	b := int(bgra[off])
	g := int(bgra[off+1])
	r := int(bgra[off+2])
	return (r*299 + g*587 + b*114) / 1000
}

type hBand struct {
	yStart, yEnd int
	xL, xR       int
}

// DetectMatrixBounds 在任意框选区域内自动定位 68×68 矩阵的纯黑外边框
func DetectMatrixBounds(bgra []byte, w, h int) (Rect, bool) {
	if w < 140 || h < 140 || len(bgra) < w*h*4 {
		return Rect{}, false
	}

	minL, maxL := 255, 0
	for y := 0; y < h; y += 2 {
		for x := 0; x < w; x += 2 {
			l := lumAt(bgra, w, x, y)
			if l < minL {
				minL = l
			}
			if l > maxL {
				maxL = l
			}
		}
	}
	if maxL-minL < 60 {
		return Rect{}, false
	}
	thr := minL + (maxL-minL)*45/100
	minRun := w / 4
	if minRun < 136 {
		minRun = 136
	}

	// 找所有包含长黑色水平线段的候选行，并合并为水平黑带
	var bands []hBand
	inBand := false
	var cur hBand
	for y := 0; y < h; y++ {
		bestLen, bestL, bestR := 0, 0, 0
		runStart := -1
		for x := 0; x < w; x++ {
			if lumAt(bgra, w, x, y) <= thr {
				if runStart < 0 {
					runStart = x
				}
			} else if runStart >= 0 {
				rl := x - runStart
				if rl > bestLen {
					bestLen, bestL, bestR = rl, runStart, x-1
				}
				runStart = -1
			}
		}
		if runStart >= 0 {
			rl := w - runStart
			if rl > bestLen {
				bestLen, bestL, bestR = rl, runStart, w-1
			}
		}

		if bestLen >= minRun {
			if !inBand {
				inBand = true
				cur = hBand{yStart: y, yEnd: y, xL: bestL, xR: bestR}
			} else if absInt(bestL-cur.xL) <= 12 && absInt(bestR-cur.xR) <= 12 {
				cur.yEnd = y
				// 取较稳健的宽度
				if bestL < cur.xL {
					cur.xL = bestL
				}
				if bestR > cur.xR {
					cur.xR = bestR
				}
			} else {
				bands = append(bands, cur)
				cur = hBand{yStart: y, yEnd: y, xL: bestL, xR: bestR}
			}
		} else if inBand {
			bands = append(bands, cur)
			inBand = false
		}
	}
	if inBand {
		bands = append(bands, cur)
	}

	// 配对顶边与底边黑带，校验正方形、左右黑边、内部白隔离环（兼容动态 N ∈ {68, 100, 132, 164}）
	for i := 0; i < len(bands); i++ {
		top := bands[i]
		bw := top.xR - top.xL + 1
		bt := top.yEnd - top.yStart + 1
		if float64(bt) < float64(bw)/230.0 || float64(bt) > float64(bw)/45.0 {
			continue
		}
		for j := len(bands) - 1; j > i; j-- {
			bot := bands[j]
			tolX := int(math.Max(4, float64(bw)*0.04))
			if absInt(bot.xL-top.xL) > tolX || absInt(bot.xR-top.xR) > tolX {
				continue
			}
			x0 := top.xL
			if bot.xL < x0 {
				x0 = bot.xL
			}
			x1 := top.xR
			if bot.xR > x1 {
				x1 = bot.xR
			}
			bw2 := x1 - x0 + 1
			bh := bot.yEnd - top.yStart + 1
			ratio := float64(bh) / float64(bw2)
			if ratio < 0.90 || ratio > 1.12 {
				continue
			}
			btBot := bot.yEnd - bot.yStart + 1
			if float64(btBot) < float64(bw2)/230.0 || float64(btBot) > float64(bw2)/45.0 {
				continue
			}
			borderPx := (bt + btBot) / 2
			if borderPx < 1 {
				borderPx = 1
			}

			// 校验左右黑边连续性（在边框厚度中心线上采样）
			lx := clampInt(x0+borderPx/2, 0, w-1)
			rx := clampInt(x1-borderPx/2, 0, w-1)
			leftDark, rightDark, vSamples := 0, 0, 0
			for y := top.yStart; y <= bot.yEnd; y += 2 {
				vSamples++
				if lumAt(bgra, w, lx, y) <= thr {
					leftDark++
				}
				if lumAt(bgra, w, rx, y) <= thr {
					rightDark++
				}
			}
			if vSamples == 0 || float64(leftDark)/float64(vSamples) < 0.85 || float64(rightDark)/float64(vSamples) < 0.85 {
				continue
			}

			// 校验内部白隔离环 (紧贴上下黑框内侧约 0.5*borderPx 处)
			gap := borderPx/2 + 1
			if gap < 2 {
				gap = 2
			}
			wyTop := clampInt(top.yEnd+gap, 0, h-1)
			wyBot := clampInt(bot.yStart-gap, 0, h-1)
			brightTop, brightBot, hSamples := 0, 0, 0
			sx0 := clampInt(x0+borderPx*2, 0, w-1)
			sx1 := clampInt(x1-borderPx*2, 0, w-1)
			for x := sx0; x <= sx1; x += 2 {
				hSamples++
				if lumAt(bgra, w, x, wyTop) > thr {
					brightTop++
				}
				if lumAt(bgra, w, x, wyBot) > thr {
					brightBot++
				}
			}
			if hSamples == 0 || float64(brightTop)/float64(hSamples) < 0.82 || float64(brightBot)/float64(hSamples) < 0.82 {
				continue
			}

			return Rect{X0: x0, Y0: top.yStart, X1: x1, Y1: bot.yEnd, BorderPx: borderPx}, true
		}
	}

	return Rect{}, false
}

func samplePatchRGB(bgra []byte, w, h int, fx0, fy0, fx1, fy1 float64) rgbF {
	x0 := clampInt(int(math.Floor(fx0)), 0, w-1)
	x1 := clampInt(int(math.Ceil(fx1)), 0, w-1)
	y0 := clampInt(int(math.Floor(fy0)), 0, h-1)
	y1 := clampInt(int(math.Ceil(fy1)), 0, h-1)
	if x1 < x0 {
		x1 = x0
	}
	if y1 < y0 {
		y1 = y0
	}
	var sr, sg, sb float64
	var cnt float64
	for y := y0; y <= y1; y++ {
		for x := x0; x <= x1; x++ {
			off := (y*w + x) * 4
			sb += float64(bgra[off])
			sg += float64(bgra[off+1])
			sr += float64(bgra[off+2])
			cnt++
		}
	}
	return rgbF{r: sr / cnt, g: sg / cnt, b: sb / cnt}
}

func sampleCellRGB(bgra []byte, w, h int, rect Rect, gridN, row, col int) rgbF {
	cellW := float64(rect.X1-rect.X0+1) / float64(gridN)
	cellH := float64(rect.Y1-rect.Y0+1) / float64(gridN)
	// 取单元格中心 40%×40% 区域求均值，抗边缘渗色与 YUV420 模糊
	cx := float64(rect.X0) + (float64(col)+0.5)*cellW
	cy := float64(rect.Y0) + (float64(row)+0.5)*cellH
	halfW := math.Max(0.5, cellW*0.20)
	halfH := math.Max(0.5, cellH*0.20)
	return samplePatchRGB(bgra, w, h, cx-halfW, cy-halfH, cx+halfW, cy+halfH)
}

func colorDist2(a, b rgbF) float64 {
	dr := a.r - b.r
	dg := a.g - b.g
	db := a.b - b.b
	return dr*dr + dg*dg + db*db
}

func classifyColor(c rgbF, cal [8]rgbF) uint8 {
	best := uint8(0)
	bestD := colorDist2(c, cal[0])
	for i := 1; i < 8; i++ {
		d := colorDist2(c, cal[i])
		if d < bestD {
			bestD = d
			best = uint8(i)
		}
	}
	return best
}

func unpackSymbols(syms []uint8, out []byte) {
	nBytes := len(out)
	for bi, si := 0, 0; bi < nBytes; bi, si = bi+3, si+8 {
		val := (uint32(syms[si]) << 21) |
			(uint32(syms[si+1]) << 18) |
			(uint32(syms[si+2]) << 15) |
			(uint32(syms[si+3]) << 12) |
			(uint32(syms[si+4]) << 9) |
			(uint32(syms[si+5]) << 6) |
			(uint32(syms[si+6]) << 3) |
			uint32(syms[si+7])
		out[bi] = byte(val >> 16)
		if bi+1 < nBytes {
			out[bi+1] = byte(val >> 8)
		}
		if bi+2 < nBytes {
			out[bi+2] = byte(val)
		}
	}
}

func decodeMatrixWithSize(bgra []byte, w, h int, rect Rect, gridN int) ([]byte, bool, string) {
	dataRowCount := gridN - 7
	dataColCount := gridN - 4
	maxDataCells := dataRowCount * dataColCount
	maxFrameBytes := (maxDataCells * 3) / 8
	calW := float64(dataColCount) / 8.0

	cellW := float64(rect.X1-rect.X0+1) / float64(gridN)
	cellH := float64(rect.Y1-rect.Y0+1) / float64(gridN)

	// 1. 读取 row 2..3 的 8 色校准条（8 等分 × 2 行，向内收缩取稳定中心）
	var cal [8]rgbF
	for i := 0; i < 8; i++ {
		cStart := 2.0 + float64(i)*calW + math.Max(1.0, calW*0.18)
		cEnd := 2.0 + float64(i+1)*calW - math.Max(1.0, calW*0.18)
		rStart := 2.0 + 0.35
		rEnd := 4.0 - 0.35
		cal[i] = samplePatchRGB(
			bgra, w, h,
			float64(rect.X0)+cStart*cellW,
			float64(rect.Y0)+rStart*cellH,
			float64(rect.X0)+cEnd*cellW,
			float64(rect.Y0)+rEnd*cellH,
		)
	}

	lum0 := cal[0].r*0.299 + cal[0].g*0.587 + cal[0].b*0.114
	lum7 := cal[7].r*0.299 + cal[7].g*0.587 + cal[7].b*0.114
	if lum7-lum0 < 80 {
		return nil, false, "校准条对比度不足"
	}
	minSep2 := math.MaxFloat64
	for i := 0; i < 8; i++ {
		for j := i + 1; j < 8; j++ {
			if d := colorDist2(cal[i], cal[j]); d < minSep2 {
				minSep2 = d
			}
		}
	}
	if minSep2 < 40*40 {
		return nil, false, "校准条颜色分离度不足(可能被遮挡)"
	}

	// 2. 先解码前 56 个符号 (21B)，读出 19B 帧头中的 blockSize
	headSyms := make([]uint8, 56)
	for k := 0; k < 56; k++ {
		r := dataRowStart + k/dataColCount
		c := dataColStart + k%dataColCount
		headSyms[k] = classifyColor(sampleCellRGB(bgra, w, h, rect, gridN, r, c), cal)
	}
	headBytes := make([]byte, 21)
	unpackSymbols(headSyms, headBytes)
	if headBytes[0] != magic0 || headBytes[1] != magic1 {
		return nil, false, "魔数不匹配"
	}
	blockSize := int(binary.BigEndian.Uint16(headBytes[5:7]))
	hdrSize := headerSize
	if (headBytes[2] & flagSegmented) != 0 {
		hdrSize = headerSize + 2
	}
	totalBytes := hdrSize + blockSize
	if blockSize == 0 || totalBytes > maxFrameBytes {
		return nil, false, "blockSize 非法"
	}

	// 3. 解码完整帧并校验 CRC32（确保多规格自动探测零误判）
	paddedBytes := ((totalBytes + 2) / 3) * 3
	needSyms := (paddedBytes / 3) * 8
	if needSyms > maxDataCells {
		return nil, false, "符号数越界"
	}
	allSyms := make([]uint8, needSyms)
	copy(allSyms, headSyms)
	for k := 56; k < needSyms; k++ {
		r := dataRowStart + k/dataColCount
		c := dataColStart + k%dataColCount
		allSyms[k] = classifyColor(sampleCellRGB(bgra, w, h, rect, gridN, r, c), cal)
	}
	frame := make([]byte, totalBytes)
	unpackSymbols(allSyms, frame)

	expected := binary.BigEndian.Uint32(frame[15:19])
	copyBuf := make([]byte, len(frame))
	copy(copyBuf, frame)
	binary.BigEndian.PutUint32(copyBuf[15:19], 0)
	if crc32IEEE(copyBuf) != expected {
		return nil, false, "CRC 校验未通过"
	}
	return frame, true, ""
}

// DecodeMatrix 自动探测矩阵规格（68 / 100 / 132 / 164）并还原一帧喷泉码字节流
func DecodeMatrix(bgra []byte, w, h int, rect Rect, hintN int) ([]byte, int, bool, string) {
	cands := make([]int, len(supportedGridSizes))
	copy(cands, supportedGridSizes)

	estN := float64(hintN)
	if rect.BorderPx > 0 {
		measured := float64(rect.X1-rect.X0+1) / float64(rect.BorderPx)
		if hintN == 0 {
			estN = measured
		}
	}
	sort.SliceStable(cands, func(i, j int) bool {
		if hintN > 0 && cands[i] == hintN {
			return true
		}
		if hintN > 0 && cands[j] == hintN {
			return false
		}
		return math.Abs(float64(cands[i])-estN) < math.Abs(float64(cands[j])-estN)
	})

	lastReason := "未匹配规格"
	for _, n := range cands {
		if frame, ok, reason := decodeMatrixWithSize(bgra, w, h, rect, n); ok {
			return frame, n, true, ""
		} else if n == cands[0] {
			lastReason = reason
		}
	}
	return nil, 0, false, lastReason
}

func absInt(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

func clampInt(x, lo, hi int) int {
	if x < lo {
		return lo
	}
	if x > hi {
		return hi
	}
	return x
}
