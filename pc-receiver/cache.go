package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

const cacheDirName = ".qr_cache"

type cacheMeta struct {
	SegTotal     int         `json:"segTotal"`
	IsCompressed bool        `json:"isCompressed"`
	SegOrigSizes map[int]int `json:"segOrigSizes"`
}

type segCache struct {
	dir  string
	meta cacheMeta
}

func newSegCache(outDir string) *segCache {
	return &segCache{
		dir: filepath.Join(outDir, cacheDirName),
		meta: cacheMeta{
			SegOrigSizes: make(map[int]int),
		},
	}
}

func (c *segCache) metaPath() string {
	return filepath.Join(c.dir, "meta.json")
}

func (c *segCache) segPath(idx int) string {
	return filepath.Join(c.dir, fmt.Sprintf("seg_%d.bin", idx))
}

func writeFileAtomic(target string, data []byte) error {
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, data, 0644); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

func (c *segCache) Clear() {
	_ = os.RemoveAll(c.dir)
	c.meta = cacheMeta{SegOrigSizes: make(map[int]int)}
}

func (c *segCache) Exists() bool {
	_, err := os.Stat(c.dir)
	return err == nil
}

// Load 恢复历史已完成的分段（仅当 segTotal > 1 且 meta.json 合法）
func (c *segCache) Load() (segTotal int, isComp bool, completed map[int][]byte) {
	completed = make(map[int][]byte)
	raw, err := os.ReadFile(c.metaPath())
	if err != nil {
		return 0, false, completed
	}
	var m cacheMeta
	if err := json.Unmarshal(raw, &m); err != nil || m.SegTotal <= 1 {
		c.Clear()
		return 0, false, completed
	}
	if m.SegOrigSizes == nil {
		m.SegOrigSizes = make(map[int]int)
	}
	c.meta = m
	for i := 0; i < m.SegTotal; i++ {
		p := c.segPath(i)
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		if expectedLen, ok := m.SegOrigSizes[i]; ok && len(b) != expectedLen {
			_ = os.Remove(p)
			continue
		}
		completed[i] = b
	}
	if len(completed) == 0 {
		// 没有已完成的段也保留 meta 清理掉，保持目录干净
		c.Clear()
		return 0, false, completed
	}
	return m.SegTotal, m.IsCompressed, completed
}

func (c *segCache) saveMeta() error {
	if err := os.MkdirAll(c.dir, 0755); err != nil {
		return err
	}
	b, err := json.Marshal(c.meta)
	if err != nil {
		return err
	}
	return writeFileAtomic(c.metaPath(), b)
}

// Matches 检查当前收到的一帧是否仍属于缓存里的同一个文件
func (c *segCache) Matches(p *ParsedFrame) bool {
	if c.meta.SegTotal == 0 {
		return true
	}
	if c.meta.SegTotal != p.SegTotal || c.meta.IsCompressed != p.IsCompressed {
		return false
	}
	if expected, ok := c.meta.SegOrigSizes[p.SegIndex]; ok && expected != p.OrigSize {
		return false
	}
	return true
}

// SaveSegment 仅对多段任务落盘已完成分段（原子写）
func (c *segCache) SaveSegment(segTotal int, isComp bool, segIdx int, data []byte) error {
	if segTotal <= 1 {
		return nil
	}
	c.meta.SegTotal = segTotal
	c.meta.IsCompressed = isComp
	if c.meta.SegOrigSizes == nil {
		c.meta.SegOrigSizes = make(map[int]int)
	}
	c.meta.SegOrigSizes[segIdx] = len(data)
	if err := os.MkdirAll(c.dir, 0755); err != nil {
		return err
	}
	if err := writeFileAtomic(c.segPath(segIdx), data); err != nil {
		return err
	}
	return c.saveMeta()
}
