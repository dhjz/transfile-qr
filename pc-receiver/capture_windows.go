//go:build windows

package main

import (
	"fmt"
	"runtime"
	"syscall"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")

	procSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware            = user32.NewProc("SetProcessDPIAware")
	procGetSystemMetrics              = user32.NewProc("GetSystemMetrics")
	procGetDC                         = user32.NewProc("GetDC")
	procReleaseDC                     = user32.NewProc("ReleaseDC")
	procRegisterClassExW              = user32.NewProc("RegisterClassExW")
	procCreateWindowExW               = user32.NewProc("CreateWindowExW")
	procDestroyWindow                 = user32.NewProc("DestroyWindow")
	procShowWindow                    = user32.NewProc("ShowWindow")
	procUpdateWindow                  = user32.NewProc("UpdateWindow")
	procDefWindowProcW                = user32.NewProc("DefWindowProcW")
	procGetMessageW                   = user32.NewProc("GetMessageW")
	procTranslateMessage              = user32.NewProc("TranslateMessage")
	procDispatchMessageW              = user32.NewProc("DispatchMessageW")
	procPostQuitMessage               = user32.NewProc("PostQuitMessage")
	procLoadCursorW                   = user32.NewProc("LoadCursorW")
	procBeginPaint                    = user32.NewProc("BeginPaint")
	procEndPaint                      = user32.NewProc("EndPaint")
	procInvalidateRect                = user32.NewProc("InvalidateRect")
	procSetCapture                    = user32.NewProc("SetCapture")
	procReleaseCapture                = user32.NewProc("ReleaseCapture")
	procSetForegroundWindow           = user32.NewProc("SetForegroundWindow")
	procDrawTextW                     = user32.NewProc("DrawTextW")

	procCreateCompatibleDC  = gdi32.NewProc("CreateCompatibleDC")
	procDeleteDC            = gdi32.NewProc("DeleteDC")
	procCreateDIBSection    = gdi32.NewProc("CreateDIBSection")
	procSelectObject        = gdi32.NewProc("SelectObject")
	procDeleteObject        = gdi32.NewProc("DeleteObject")
	procBitBlt              = gdi32.NewProc("BitBlt")
	procCreatePen           = gdi32.NewProc("CreatePen")
	procGetStockObject      = gdi32.NewProc("GetStockObject")
	procSetTextColor        = gdi32.NewProc("SetTextColor")
	procSetBkColor          = gdi32.NewProc("SetBkColor")
	procSetBkMode           = gdi32.NewProc("SetBkMode")
	procRectangle           = gdi32.NewProc("Rectangle")

	procGetModuleHandleW = kernel32.NewProc("GetModuleHandleW")
)

const (
	smXVirtualScreen  = 76
	smYVirtualScreen  = 77
	smCXVirtualScreen = 78
	smCYVirtualScreen = 79

	srccopy      = 0x00CC0020
	biRGB        = 0
	dibRGBColors = 0

	wsPopup        = 0x80000000
	wsExTopmost    = 0x00000008
	wsExToolWindow = 0x00000080
	swShow         = 5

	idcCross = 32515

	wmDestroy     = 0x0002
	wmPaint       = 0x000F
	wmKeyDown     = 0x0100
	wmMouseMove   = 0x0200
	wmLButtonDown = 0x0201
	wmLButtonUp   = 0x0202
	wmRButtonUp   = 0x0205
	vkEscape      = 0x1B

	psSolid     = 0
	nullBrush   = 5
	opaqueBk    = 2
	dtLeft      = 0x00000000
	dtNoClip    = 0x00000100
	dtSingleLn  = 0x00000020
)

type bitmapInfoHeader struct {
	biSize          uint32
	biWidth         int32
	biHeight        int32
	biPlanes        uint16
	biBitCount      uint16
	biCompression   uint32
	biSizeImage     uint32
	biXPelsPerMeter int32
	biYPelsPerMeter int32
	biClrUsed       uint32
	biClrImportant  uint32
}

type bitmapInfo struct {
	bmiHeader bitmapInfoHeader
	bmiColors [1]uint32
}

type point struct {
	x, y int32
}

type winRect struct {
	left, top, right, bottom int32
}

type msg struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      point
}

type wndClassExW struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

type paintStruct struct {
	hdc         uintptr
	fErase      int32
	rcPaint     winRect
	fRestore    int32
	fIncUpdate  int32
	rgbReserved [32]byte
}

// EnablePerMonitorDPI 开启高 DPI 感知，确保框选坐标和截图均为物理像素
func EnablePerMonitorDPI() {
	// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
	if procSetProcessDpiAwarenessContext.Find() == nil {
		ret, _, _ := procSetProcessDpiAwarenessContext.Call(^uintptr(3))
		if ret != 0 {
			return
		}
	}
	if procSetProcessDPIAware.Find() == nil {
		procSetProcessDPIAware.Call()
	}
}

// ScreenCapturer 复用 DIB 缓冲区，仅抓取指定矩形区域（非全屏）
type ScreenCapturer struct {
	X, Y, W, H int
	screenDC   uintptr
	memDC      uintptr
	hbmp       uintptr
	oldObj     uintptr
	buf        []byte
}

func NewScreenCapturer(x, y, w, h int) (*ScreenCapturer, error) {
	screenDC, _, _ := procGetDC.Call(0)
	if screenDC == 0 {
		return nil, fmt.Errorf("GetDC 失败")
	}
	memDC, _, _ := procCreateCompatibleDC.Call(screenDC)
	if memDC == 0 {
		procReleaseDC.Call(0, screenDC)
		return nil, fmt.Errorf("CreateCompatibleDC 失败")
	}
	var bi bitmapInfo
	bi.bmiHeader = bitmapInfoHeader{
		biSize:        uint32(unsafe.Sizeof(bi.bmiHeader)),
		biWidth:       int32(w),
		biHeight:      -int32(h), // negative => top-down DIB
		biPlanes:      1,
		biBitCount:    32,
		biCompression: biRGB,
	}
	var bitsPtr uintptr
	hbmp, _, _ := procCreateDIBSection.Call(
		memDC,
		uintptr(unsafe.Pointer(&bi)),
		dibRGBColors,
		uintptr(unsafe.Pointer(&bitsPtr)),
		0,
		0,
	)
	if hbmp == 0 || bitsPtr == 0 {
		procDeleteDC.Call(memDC)
		procReleaseDC.Call(0, screenDC)
		return nil, fmt.Errorf("CreateDIBSection 失败")
	}
	oldObj, _, _ := procSelectObject.Call(memDC, hbmp)
	buf := unsafe.Slice((*byte)(unsafe.Pointer(bitsPtr)), w*h*4)
	return &ScreenCapturer{
		X: x, Y: y, W: w, H: h,
		screenDC: screenDC, memDC: memDC, hbmp: hbmp, oldObj: oldObj, buf: buf,
	}, nil
}

func (c *ScreenCapturer) Capture() []byte {
	procBitBlt.Call(
		c.memDC, 0, 0, uintptr(c.W), uintptr(c.H),
		c.screenDC, uintptr(c.X), uintptr(c.Y),
		srccopy,
	)
	return c.buf
}

func (c *ScreenCapturer) Close() {
	if c.memDC != 0 {
		procSelectObject.Call(c.memDC, c.oldObj)
		procDeleteObject.Call(c.hbmp)
		procDeleteDC.Call(c.memDC)
		c.memDC = 0
	}
	if c.screenDC != 0 {
		procReleaseDC.Call(0, c.screenDC)
		c.screenDC = 0
	}
}

// --- 框选覆盖层 ---

type selectorState struct {
	vx, vy, vw, vh int
	origDC, dimDC  uintptr
	backDC         uintptr
	pen            uintptr
	dragging       bool
	startX, startY int
	curX, curY     int
	done           bool
	canceled       bool
	resX, resY     int
	resW, resH     int
}

var activeSel *selectorState

func getSelRect(s *selectorState) (x0, y0, x1, y1 int) {
	x0, x1 = s.startX, s.curX
	if x1 < x0 {
		x0, x1 = x1, x0
	}
	y0, y1 = s.startY, s.curY
	if y1 < y0 {
		y0, y1 = y1, y0
	}
	return
}

func selWndProc(hwnd, uMsg, wParam, lParam uintptr) uintptr {
	s := activeSel
	if s == nil {
		r, _, _ := procDefWindowProcW.Call(hwnd, uMsg, wParam, lParam)
		return r
	}
	switch uMsg {
	case wmLButtonDown:
		s.dragging = true
		s.startX = int(int16(lParam & 0xffff))
		s.startY = int(int16((lParam >> 16) & 0xffff))
		s.curX, s.curY = s.startX, s.startY
		procSetCapture.Call(hwnd)
		procInvalidateRect.Call(hwnd, 0, 0)
		return 0
	case wmMouseMove:
		if s.dragging {
			s.curX = int(int16(lParam & 0xffff))
			s.curY = int(int16((lParam >> 16) & 0xffff))
			procInvalidateRect.Call(hwnd, 0, 0)
		}
		return 0
	case wmLButtonUp:
		if s.dragging {
			s.dragging = false
			procReleaseCapture.Call()
			s.curX = int(int16(lParam & 0xffff))
			s.curY = int(int16((lParam >> 16) & 0xffff))
			x0, y0, x1, y1 := getSelRect(s)
			rw, rh := x1-x0, y1-y0
			if rw >= 140 && rh >= 140 {
				s.resX = s.vx + x0
				s.resY = s.vy + y0
				s.resW = rw
				s.resH = rh
				s.done = true
				procDestroyWindow.Call(hwnd)
			} else {
				procInvalidateRect.Call(hwnd, 0, 0)
			}
		}
		return 0
	case wmRButtonUp:
		s.canceled = true
		procDestroyWindow.Call(hwnd)
		return 0
	case wmKeyDown:
		if wParam == vkEscape {
			s.canceled = true
			procDestroyWindow.Call(hwnd)
			return 0
		}
	case wmPaint:
		var ps paintStruct
		hdc, _, _ := procBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		procBitBlt.Call(s.backDC, 0, 0, uintptr(s.vw), uintptr(s.vh), s.dimDC, 0, 0, srccopy)

		var label string
		lx, ly := 20, 20
		if s.dragging {
			x0, y0, x1, y1 := getSelRect(s)
			rw, rh := x1-x0, y1-y0
			if rw > 0 && rh > 0 {
				procBitBlt.Call(s.backDC, uintptr(x0), uintptr(y0), uintptr(rw), uintptr(rh), s.origDC, uintptr(x0), uintptr(y0), srccopy)
				oldPen, _, _ := procSelectObject.Call(s.backDC, s.pen)
				nullB, _, _ := procGetStockObject.Call(nullBrush)
				oldBrush, _, _ := procSelectObject.Call(s.backDC, nullB)
				procRectangle.Call(s.backDC, uintptr(x0), uintptr(y0), uintptr(x1), uintptr(y1))
				procSelectObject.Call(s.backDC, oldBrush)
				procSelectObject.Call(s.backDC, oldPen)
			}
			label = fmt.Sprintf(" %d × %d px  |  松开鼠标开始识别，右键或 ESC 取消 ", rw, rh)
			lx = x0
			ly = y0 - 24
			if ly < 8 {
				ly = y1 + 8
			}
		} else {
			label = " 请拖拽框选远程桌面上的 8 色矩阵区域（留一点白边即可） | 右键或 ESC 取消 "
		}

		txtPtr, _ := syscall.UTF16PtrFromString(label)
		procSetBkMode.Call(s.backDC, opaqueBk)
		procSetBkColor.Call(s.backDC, 0x001e293b) // dark slate BGR
		procSetTextColor.Call(s.backDC, 0x00ffffff)
		rc := winRect{left: int32(lx), top: int32(ly), right: int32(lx + 900), bottom: int32(ly + 30)}
		procDrawTextW.Call(s.backDC, uintptr(unsafe.Pointer(txtPtr)), ^uintptr(0), uintptr(unsafe.Pointer(&rc)), dtLeft|dtSingleLn|dtNoClip)

		procBitBlt.Call(hdc, 0, 0, uintptr(s.vw), uintptr(s.vh), s.backDC, 0, 0, srccopy)
		procEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		return 0
	case wmDestroy:
		procPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := procDefWindowProcW.Call(hwnd, uMsg, wParam, lParam)
	return r
}

// SelectScreenRegion 弹出半暗全屏覆盖层让用户拖拽框选监控区域
func SelectScreenRegion() (x, y, w, h int, ok bool, err error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	vxR, _, _ := procGetSystemMetrics.Call(smXVirtualScreen)
	vyR, _, _ := procGetSystemMetrics.Call(smYVirtualScreen)
	vwR, _, _ := procGetSystemMetrics.Call(smCXVirtualScreen)
	vhR, _, _ := procGetSystemMetrics.Call(smCYVirtualScreen)
	vx, vy, vw, vh := int(int32(vxR)), int(int32(vyR)), int(int32(vwR)), int(int32(vhR))
	if vw <= 0 || vh <= 0 {
		return 0, 0, 0, 0, false, fmt.Errorf("无法获取屏幕尺寸")
	}

	// 一次性抓取覆盖层底图（原图 + 变暗图 + 双缓冲）
	origCap, err := NewScreenCapturer(vx, vy, vw, vh)
	if err != nil {
		return 0, 0, 0, 0, false, err
	}
	defer origCap.Close()
	origBuf := origCap.Capture()

	dimCap, err := NewScreenCapturer(vx, vy, vw, vh)
	if err != nil {
		return 0, 0, 0, 0, false, err
	}
	defer dimCap.Close()
	for i := 0; i < len(origBuf); i += 4 {
		dimCap.buf[i] = byte(int(origBuf[i]) * 42 / 100)
		dimCap.buf[i+1] = byte(int(origBuf[i+1]) * 42 / 100)
		dimCap.buf[i+2] = byte(int(origBuf[i+2]) * 42 / 100)
		dimCap.buf[i+3] = 255
	}

	backCap, err := NewScreenCapturer(vx, vy, vw, vh)
	if err != nil {
		return 0, 0, 0, 0, false, err
	}
	defer backCap.Close()

	pen, _, _ := procCreatePen.Call(psSolid, 2, 0x0000e600) // bright green
	defer procDeleteObject.Call(pen)

	s := &selectorState{
		vx: vx, vy: vy, vw: vw, vh: vh,
		origDC: origCap.memDC, dimDC: dimCap.memDC, backDC: backCap.memDC,
		pen: pen,
	}
	activeSel = s
	defer func() { activeSel = nil }()

	hInst, _, _ := procGetModuleHandleW.Call(0)
	clsName, _ := syscall.UTF16PtrFromString("ColorMatrixSelectorClass")
	cursor, _, _ := procLoadCursorW.Call(0, idcCross)

	wc := wndClassExW{
		cbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		lpfnWndProc:   syscall.NewCallback(selWndProc),
		hInstance:     hInst,
		hCursor:       cursor,
		lpszClassName: clsName,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	title, _ := syscall.UTF16PtrFromString("Select Color Matrix Region")
	hwnd, _, _ := procCreateWindowExW.Call(
		wsExTopmost|wsExToolWindow,
		uintptr(unsafe.Pointer(clsName)),
		uintptr(unsafe.Pointer(title)),
		wsPopup,
		uintptr(vx), uintptr(vy), uintptr(vw), uintptr(vh),
		0, 0, hInst, 0,
	)
	if hwnd == 0 {
		return 0, 0, 0, 0, false, fmt.Errorf("CreateWindowExW 失败")
	}
	procShowWindow.Call(hwnd, swShow)
	procUpdateWindow.Call(hwnd)
	procSetForegroundWindow.Call(hwnd)

	var m msg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}

	if s.canceled || !s.done {
		return 0, 0, 0, 0, false, nil
	}
	return s.resX, s.resY, s.resW, s.resH, true, nil
}
