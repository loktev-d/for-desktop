// Windows helper. Report only visibility fractions or a game focus flag.
package main

import (
	"encoding/json"
	"image"
	"os"
	"runtime"
	"strconv"
	"syscall"
	"unsafe"
)

var (
	user         = syscall.NewLazyDLL("user32.dll")
	dwmGet       = syscall.NewLazyDLL("dwmapi.dll").NewProc("DwmGetWindowAttribute")
	visible      = user.NewProc("IsWindowVisible")
	iconic       = user.NewProc("IsIconic")
	style        = user.NewProc("GetWindowLongW")
	bounds       = user.NewProc("GetWindowRect")
	clientOrigin = user.NewProc("ClientToScreen")
	enumWindows  = user.NewProc("EnumWindows")
	enumMonitors = user.NewProc("EnumDisplayMonitors")
)

type rect struct{ left, top, right, bottom int32 }

func (r rect) image() image.Rectangle {
	return image.Rect(int(r.left), int(r.top), int(r.right), int(r.bottom))
}

func main() {
	if len(os.Args) < 2 {
		return
	}
	if os.Args[1] == "--foreground" {
		watchForeground(os.Args[2:])
		return
	}
	runtime.LockOSThread()
	// Per-monitor V2. Player coordinates already include the renderer's devicePixelRatio.
	ok, _, _ := user.NewProc("SetProcessDpiAwarenessContext").Call(^uintptr(3))
	if ok == 0 {
		return
	}
	handle, err := strconv.ParseUint(os.Args[1], 10, 64)
	if err != nil {
		return
	}
	target := uintptr(handle)
	var screens, covers []image.Rectangle
	var found bool
	monitor := syscall.NewCallback(func(_, _ uintptr, r *rect, _ uintptr) uintptr {
		screens = append(screens, r.image())
		return 1
	})
	window := syscall.NewCallback(func(h, _ uintptr) uintptr {
		if h == target {
			found = true
			return 0
		}
		if v, _, _ := visible.Call(h); v == 0 {
			return 1
		}
		if v, _, _ := iconic.Call(h); v != 0 {
			return 1
		}
		// GWL_EXSTYLE. Ignore transparent overlays and layered windows of unknown opacity.
		ex, _, _ := style.Call(h, ^uintptr(19))
		if ex&(0x20|0x80000) != 0 {
			return 1
		}
		var cloaked uint32
		dwmGet.Call(h, 14, uintptr(unsafe.Pointer(&cloaked)), 4)
		if cloaked != 0 {
			return 1
		}
		var r rect
		// DWMWA_EXTENDED_FRAME_BOUNDS excludes invisible resize borders.
		if hr, _, _ := dwmGet.Call(h, 9, uintptr(unsafe.Pointer(&r)), unsafe.Sizeof(r)); hr != 0 {
			if v, _, _ := bounds.Call(h, uintptr(unsafe.Pointer(&r))); v == 0 {
				return 1
			}
		}
		if !r.image().Empty() {
			covers = append(covers, r.image())
		}
		return 1
	})
	in, out := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
	for {
		var players [][4]int
		if in.Decode(&players) != nil {
			return
		}
		screens, covers, found = screens[:0], covers[:0], false
		var origin [2]int32
		valid, _, _ := clientOrigin.Call(target, uintptr(unsafe.Pointer(&origin)))
		enumMonitors.Call(0, 0, monitor, 0)
		enumWindows.Call(window, 0)
		if !found || len(screens) == 0 || valid == 0 {
			return
		}
		result := make([]float64, len(players))
		for i, p := range players {
			r := image.Rect(p[0], p[1], p[2], p[3]).Add(image.Pt(int(origin[0]), int(origin[1])))
			result[i] = fraction(r, screens, covers)
		}
		if out.Encode(result) != nil {
			return
		}
	}
}
