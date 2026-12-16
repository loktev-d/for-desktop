package main

import (
	"fmt"
	"io"
	"os"
	"strconv"
	"time"
	"unsafe"
)

// Only the game focus flag goes to Electron. No window enumeration or titles.
func watchForeground(args []string) {
	games := make(map[uint32]bool)
	for _, arg := range args {
		pid, err := strconv.ParseUint(arg, 10, 32)
		if err == nil && pid != 0 {
			games[uint32(pid)] = true
		}
	}
	if len(games) == 0 {
		return
	}
	foreground := user.NewProc("GetForegroundWindow")
	owner := user.NewProc("GetWindowThreadProcessId")
	// Stop on parent exit, including when there are no further focus changes.
	done := make(chan struct{})
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); close(done) }()
	tick := time.NewTicker(120 * time.Millisecond)
	defer tick.Stop()
	var last bool
	for first := true; ; first = false {
		var pid uint32
		hwnd, _, _ := foreground.Call()
		if hwnd != 0 {
			owner.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
		}
		active := games[pid]
		if first || active != last {
			if _, err := fmt.Println(active); err != nil {
				return
			}
			last = active
		}
		select {
		case <-done:
			return
		case <-tick.C:
		}
	}
}
