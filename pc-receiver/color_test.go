package main

import (
	"bytes"
	"compress/flate"
	"crypto/rand"
	"encoding/binary"
	"math"
	"testing"
)

var testPalette = [8][3]uint8{
	{0, 0, 0},
	{0, 0, 255},
	{0, 255, 0},
	{0, 255, 255},
	{255, 0, 0},
	{255, 0, 255},
	{255, 255, 0},
	{255, 255, 255},
}

func makeFrame(data []byte, blockSize int, isComp bool, dropId uint32) []byte {
	K := (len(data) + blockSize - 1) / blockSize
	indices := pickBlockIndices(dropId, K)
	payload := make([]byte, blockSize)
	for _, idx := range indices {
		s := idx * blockSize
		e := s + blockSize
		if e > len(data) {
			e = len(data)
		}
		for i := 0; i < e-s; i++ {
			payload[i] ^= data[s+i]
		}
	}
	frame := make([]byte, headerSize+blockSize)
	frame[0] = magic0
	frame[1] = magic1
	if isComp {
		frame[2] = 1
	}
	binary.BigEndian.PutUint16(frame[3:5], uint16(K))
	binary.BigEndian.PutUint16(frame[5:7], uint16(blockSize))
	binary.BigEndian.PutUint32(frame[7:11], uint32(len(data)))
	binary.BigEndian.PutUint32(frame[11:15], dropId)
	copy(frame[headerSize:], payload)
	binary.BigEndian.PutUint32(frame[15:19], 0)
	binary.BigEndian.PutUint32(frame[15:19], crc32IEEE(frame))
	return frame
}

func bytesToSyms(b []byte) []uint8 {
	padded := ((len(b) + 2) / 3) * 3
	syms := make([]uint8, (padded/3)*8)
	for i, j := 0, 0; i < padded; i, j = i+3, j+8 {
		var b0, b1, b2 uint32
		if i < len(b) {
			b0 = uint32(b[i])
		}
		if i+1 < len(b) {
			b1 = uint32(b[i+1])
		}
		if i+2 < len(b) {
			b2 = uint32(b[i+2])
		}
		val := (b0 << 16) | (b1 << 8) | b2
		syms[j] = uint8((val >> 21) & 7)
		syms[j+1] = uint8((val >> 18) & 7)
		syms[j+2] = uint8((val >> 15) & 7)
		syms[j+3] = uint8((val >> 12) & 7)
		syms[j+4] = uint8((val >> 9) & 7)
		syms[j+5] = uint8((val >> 6) & 7)
		syms[j+6] = uint8((val >> 3) & 7)
		syms[j+7] = uint8(val & 7)
	}
	return syms
}

// renderSynthetic 渲染带任意偏移、暗背景、可选色偏与噪声的 BGRA 测试图像
func renderSynthetic(frame []byte, gridN int, cellPx float64, padL, padT, padR, padB int, tint [3]int, bg [3]uint8) ([]byte, int, int) {
	dataRowCount := gridN - 7
	dataColCount := gridN - 4
	maxDataCells := dataRowCount * dataColCount
	calW := dataColCount / 8
	matPx := int(math.Round(float64(gridN) * cellPx))
	qPx := int(math.Round(2 * cellPx))
	w := padL + qPx + matPx + qPx + padR
	h := padT + qPx + matPx + qPx + padB
	bgra := make([]byte, w*h*4)

	setPx := func(x, y int, r, g, b uint8) {
		if x < 0 || y < 0 || x >= w || y >= h {
			return
		}
		off := (y*w + x) * 4
		bgra[off] = b
		bgra[off+1] = g
		bgra[off+2] = r
		bgra[off+3] = 255
	}
	applyTint := func(rgb [3]uint8) [3]uint8 {
		var out [3]uint8
		for i := 0; i < 3; i++ {
			v := int(float64(rgb[i])*0.85) + 18 + tint[i]
			if v < 0 {
				v = 0
			} else if v > 255 {
				v = 255
			}
			out[i] = uint8(v)
		}
		return out
	}

	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			setPx(x, y, bg[0], bg[1], bg[2])
		}
	}

	fillCell := func(row, col int, colorIdx int) {
		c := applyTint(testPalette[colorIdx])
		x0 := padL + qPx + int(math.Round(float64(col)*cellPx))
		x1 := padL + qPx + int(math.Round(float64(col+1)*cellPx))
		y0 := padT + qPx + int(math.Round(float64(row)*cellPx))
		y1 := padT + qPx + int(math.Round(float64(row+1)*cellPx))
		for y := y0; y < y1; y++ {
			for x := x0; x < x1; x++ {
				setPx(x, y, c[0], c[1], c[2])
			}
		}
	}

	white := applyTint(testPalette[7])
	for y := padT; y < padT+qPx+matPx+qPx; y++ {
		for x := padL; x < padL+qPx+matPx+qPx; x++ {
			setPx(x, y, white[0], white[1], white[2])
		}
	}

	for i := 0; i < gridN; i++ {
		fillCell(0, i, 0)
		fillCell(gridN-1, i, 0)
		fillCell(i, 0, 0)
		fillCell(i, gridN-1, 0)
	}
	for ci := 0; ci < 8; ci++ {
		for r := 2; r < 4; r++ {
			for c := 2 + ci*calW; c < 2+(ci+1)*calW; c++ {
				fillCell(r, c, ci)
			}
		}
	}
	syms := bytesToSyms(frame)
	for k := 0; k < maxDataCells; k++ {
		r := dataRowStart + k/dataColCount
		c := dataColStart + k%dataColCount
		ci := 7
		if k < len(syms) {
			ci = int(syms[k])
		} else if (r+c)&1 == 1 {
			ci = 0
		}
		fillCell(r, c, ci)
	}
	return bgra, w, h
}

func TestMatrixRoundTripWithOffsetAndTint(t *testing.T) {
	rawFile := make([]byte, 12000)
	rand.Read(rawFile)
	name := []byte("远程测试_文件.bin")
	var packed bytes.Buffer
	binary.Write(&packed, binary.BigEndian, uint16(len(name)))
	packed.Write(name)
	packed.Write(rawFile)

	dec := NewFountainDecoder()
	var dropId uint32
	cases := []struct {
		cell float64
		tint [3]int
		bg   [3]uint8
		pad  int
	}{
		{6.0, [3]int{0, 0, 0}, [3]uint8{17, 17, 17}, 30},
		{8.0, [3]int{15, -5, -10}, [3]uint8{30, 35, 45}, 55},
		{7.3, [3]int{-8, 6, 12}, [3]uint8{220, 225, 230}, 40},
		{10.0, [3]int{0, 0, 0}, [3]uint8{0, 0, 0}, 20},
	}

	for i := 0; !dec.IsDone() && i < 60; i++ {
		tc := cases[i%len(cases)]
		frame := makeFrame(packed.Bytes(), 1200, false, dropId)
		dropId++
		if i == 1 || i == 3 {
			continue
		}
		img, w, h := renderSynthetic(frame, 68, tc.cell, tc.pad, tc.pad+12, tc.pad+5, tc.pad+20, tc.tint, tc.bg)
		rect, ok := DetectMatrixBounds(img, w, h)
		if !ok {
			t.Fatalf("frame %d (cell=%.1f): DetectMatrixBounds failed", i, tc.cell)
		}
		got, gotN, ok, reason := DecodeMatrix(img, w, h, rect, 0)
		if !ok || gotN != 68 {
			t.Fatalf("frame %d (cell=%.1f): DecodeMatrix failed: n=%d reason=%s", i, tc.cell, gotN, reason)
		}
		if !bytes.Equal(got, frame) {
			t.Fatalf("frame %d: decoded bytes mismatch", i)
		}
		dec.AddFrame(got)
	}
	if !dec.IsDone() {
		t.Fatalf("decoder did not finish: %d/%d", len(dec.Solved), dec.TotalBlocks)
	}
	gotName, gotData, err := dec.Result()
	if err != nil {
		t.Fatalf("Result error: %v", err)
	}
	if gotName != "远程测试_文件.bin" {
		t.Fatalf("filename mismatch: got %q", gotName)
	}
	if !bytes.Equal(gotData, rawFile) {
		t.Fatalf("file content mismatch")
	}
}

func TestDynamicGridSizes(t *testing.T) {
	for _, gridN := range supportedGridSizes {
		bs := gridMaxFrameBytes(gridN) - headerSize
		raw := make([]byte, bs)
		rand.Read(raw)
		frame := makeFrame(raw, bs, false, 0)
		cell := 6.0
		if gridN >= 164 {
			cell = 5.0
		}
		img, w, h := renderSynthetic(frame, gridN, cell, 30, 30, 30, 30, [3]int{8, -4, 6}, [3]uint8{17, 17, 17})
		rect, ok := DetectMatrixBounds(img, w, h)
		if !ok {
			t.Fatalf("gridN=%d: DetectMatrixBounds failed", gridN)
		}
		got, gotN, ok, reason := DecodeMatrix(img, w, h, rect, 0)
		if !ok || gotN != gridN {
			t.Fatalf("gridN=%d: DecodeMatrix failed: gotN=%d reason=%s", gridN, gotN, reason)
		}
		if !bytes.Equal(got, frame) {
			t.Fatalf("gridN=%d: byte mismatch", gridN)
		}
	}
}

func TestCompressedSmallFile(t *testing.T) {
	rawFile := bytes.Repeat([]byte("你好世界 Hello Fountain Color Matrix!\n"), 100)
	name := []byte("中文报告.txt")
	var packed bytes.Buffer
	binary.Write(&packed, binary.BigEndian, uint16(len(name)))
	packed.Write(name)
	packed.Write(rawFile)

	var comp bytes.Buffer
	fw, _ := flate.NewWriter(&comp, flate.BestCompression)
	fw.Write(packed.Bytes())
	fw.Close()

	dec := NewFountainDecoder()
	frame := makeFrame(comp.Bytes(), 1200, true, 0)
	img, w, h := renderSynthetic(frame, 68, 8.0, 25, 25, 25, 25, [3]int{0, 0, 0}, [3]uint8{20, 20, 20})
	rect, ok := DetectMatrixBounds(img, w, h)
	if !ok {
		t.Fatal("detect failed")
	}
	got, gotN, ok, reason := DecodeMatrix(img, w, h, rect, 0)
	if !ok || gotN != 68 {
		t.Fatalf("decode failed: n=%d reason=%s", gotN, reason)
	}
	dec.AddFrame(got)
	if !dec.IsDone() {
		t.Fatal("expected K=1 done")
	}
	gotName, gotData, err := dec.Result()
	if err != nil {
		t.Fatalf("Result error: %v", err)
	}
	if gotName != "中文报告.txt" || !bytes.Equal(gotData, rawFile) {
		t.Fatalf("mismatch: name=%q len=%d/%d", gotName, len(gotData), len(rawFile))
	}
}

func makeSegmentedFrame(data []byte, blockSize int, isComp bool, dropId uint32, segIdx, segTotal int) []byte {
	K := (len(data) + blockSize - 1) / blockSize
	indices := pickBlockIndices(dropId, K)
	payload := make([]byte, blockSize)
	for _, idx := range indices {
		s := idx * blockSize
		e := s + blockSize
		if e > len(data) {
			e = len(data)
		}
		for i := 0; i < e-s; i++ {
			payload[i] ^= data[s+i]
		}
	}
	frame := make([]byte, headerSize+2+blockSize)
	frame[0] = magic0
	frame[1] = magic1
	flags := byte(flagSegmented)
	if isComp {
		flags |= flagCompressed
	}
	frame[2] = flags
	binary.BigEndian.PutUint16(frame[3:5], uint16(K))
	binary.BigEndian.PutUint16(frame[5:7], uint16(blockSize))
	binary.BigEndian.PutUint32(frame[7:11], uint32(len(data)))
	binary.BigEndian.PutUint32(frame[11:15], dropId)
	frame[19] = byte(segIdx)
	frame[20] = byte(segTotal)
	copy(frame[headerSize+2:], payload)
	binary.BigEndian.PutUint32(frame[15:19], 0)
	binary.BigEndian.PutUint32(frame[15:19], crc32IEEE(frame))
	return frame
}

func TestSegmentedColorMatrix(t *testing.T) {
	rawFile := make([]byte, 25000)
	rand.Read(rawFile)
	name := []byte("分段矩阵测试.bin")
	var packed bytes.Buffer
	binary.Write(&packed, binary.BigEndian, uint16(len(name)))
	packed.Write(name)
	packed.Write(rawFile)

	pBytes := packed.Bytes()
	segSize := 10000
	var segs [][]byte
	for off := 0; off < len(pBytes); off += segSize {
		end := off + segSize
		if end > len(pBytes) {
			end = len(pBytes)
		}
		segs = append(segs, pBytes[off:end])
	}
	if len(segs) != 3 {
		t.Fatalf("expected 3 segments, got %d", len(segs))
	}

	completed := make(map[int][]byte)
	// 乱序接收: 第 3 段 -> 第 1 段 -> 第 2 段
	for _, si := range []int{2, 0, 1} {
		dec := NewFountainDecoder()
		for id := uint32(0); !dec.IsDone() && id < 50; id++ {
			frame := makeSegmentedFrame(segs[si], 1400, false, id, si, len(segs))
			img, w, h := renderSynthetic(frame, 68, 6.0, 20, 20, 20, 20, [3]int{0, 0, 0}, [3]uint8{17, 17, 17})
			rect, ok := DetectMatrixBounds(img, w, h)
			if !ok {
				t.Fatalf("seg %d id %d: detect failed", si, id)
			}
			got, gotN, ok, reason := DecodeMatrix(img, w, h, rect, 0)
			if !ok || gotN != 68 {
				t.Fatalf("seg %d id %d: decode failed: n=%d reason=%s", si, id, gotN, reason)
			}
			p, ok := ParseFrame(got)
			if !ok || p.SegIndex != si || p.SegTotal != len(segs) {
				t.Fatalf("seg %d id %d: ParseFrame mismatch", si, id)
			}
			dec.AddParsedFrame(p)
		}
		if !dec.IsDone() {
			t.Fatalf("seg %d not complete", si)
		}
		b, err := dec.RawBytes()
		if err != nil {
			t.Fatalf("seg %d RawBytes error: %v", si, err)
		}
		completed[si] = b
	}

	var merged []byte
	for i := 0; i < len(segs); i++ {
		merged = append(merged, completed[i]...)
	}
	gotName, gotData, err := UnpackFile(merged, false)
	if err != nil {
		t.Fatalf("UnpackFile error: %v", err)
	}
	if gotName != "分段矩阵测试.bin" || !bytes.Equal(gotData, rawFile) {
		t.Fatalf("mismatch: name=%q len=%d/%d", gotName, len(gotData), len(rawFile))
	}
}

func TestSegCacheResumeAndInvalidate(t *testing.T) {
	dir := t.TempDir()
	c := newSegCache(dir)
	seg0 := bytes.Repeat([]byte{0xAB}, 1024)
	if err := c.SaveSegment(3, true, 0, seg0); err != nil {
		t.Fatalf("SaveSegment failed: %v", err)
	}
	// 模拟重启恢复
	c2 := newSegCache(dir)
	st, comp, done := c2.Load()
	if st != 3 || !comp || !bytes.Equal(done[0], seg0) {
		t.Fatalf("Load mismatch: segTotal=%d comp=%v len=%d", st, comp, len(done[0]))
	}
	// 同一文件应匹配
	if !c2.Matches(&ParsedFrame{SegTotal: 3, IsCompressed: true, SegIndex: 0, OrigSize: 1024}) {
		t.Fatal("expected match for same file")
	}
	// 新文件(同段数但段长不同)应判定不匹配
	if c2.Matches(&ParsedFrame{SegTotal: 3, IsCompressed: true, SegIndex: 0, OrigSize: 2048}) {
		t.Fatal("expected mismatch for different seg size")
	}
	// 清理后目录应不存在
	c2.Clear()
	if c2.Exists() {
		t.Fatal("expected cache dir removed after Clear")
	}
}
