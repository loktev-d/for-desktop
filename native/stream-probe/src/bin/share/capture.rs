use anyhow::{Result, ensure};
use serde::Deserialize;
use std::num::NonZeroU32;

#[derive(Deserialize)]
pub struct Request {
    pub token: String,
    limit: u32,
    fps: u32,
    #[serde(flatten)]
    source: Source,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Source {
    Display {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    },
    Window {
        handle: NonZeroU32,
    },
}

enum Target {
    #[cfg(target_os = "linux")]
    Portal(Box<super::portal::Portal>),
    Display(usize),
    Window {
        handle: NonZeroU32,
        process: u32,
        thread: u32,
    },
}

pub struct Capture {
    target: Target,
    width: u32,
    height: u32,
    pub fps: u32,
    pub kbps: u32,
}

pub fn bitrate(limit: u32, fps: u32) -> Result<u32> {
    Ok(match (limit, fps) {
        (720, 30) => 1800,
        (720, 60) => 3000,
        (1080, 30) => 4500,
        (1080, 60) => 6000,
        (1440, 30) => 8000,
        (1440, 60) => 12000,
        _ => anyhow::bail!("Unsupported preset"),
    })
}
impl Capture {
    #[cfg(target_os = "linux")]
    pub fn from_portal(portal: super::portal::Portal, limit: u32, fps: u32, kbps: u32) -> Self {
        Self {
            target: Target::Portal(Box::new(portal)),
            width: 4096,
            height: limit,
            fps,
            kbps,
        }
    }
    #[cfg(target_os = "linux")]
    pub async fn close(self) {
        if let Target::Portal(p) = self.target {
            p.close().await
        }
    }
    pub fn needs_check(&self) -> bool {
        !matches!(self.target, Target::Display(_))
    }

    fn new(target: Target, w: u32, h: u32, limit: u32, fps: u32) -> Result<Self> {
        ensure!(
            !matches!(target, Target::Display(0))
                && (2..=32768).contains(&w)
                && (2..=32768).contains(&h),
            "Invalid capture dimensions"
        );
        let kbps = bitrate(limit, fps)?;
        let height = h.min(limit);
        let width = (w * height / h) & !1;
        let height = height & !1;
        ensure!(width >= 2 && width <= 4096, "Unsupported dimensions");
        Ok(Self {
            target,
            width,
            height,
            fps,
            kbps,
        })
    }
    #[cfg(target_os = "linux")]
    pub async fn prepare_pipeline(&self) -> Result<()> {
        if let Target::Portal(p) = &self.target {
            p.prepare()
                .await
                .inspect_err(|_| println!("DIAG stage=portal reason=pipewire-remote-failed"))?;
        }
        Ok(())
    }

    pub fn pipeline(&self, encoder: &str, options: &str) -> String {
        let Self {
            target,
            width,
            height,
            fps,
            ..
        } = self;
        let source = match target {
            #[cfg(target_os = "linux")]
            Target::Portal(portal) => {
                return super::linux::pipeline(&portal.source(), *height, *fps, encoder, options);
            }
            Target::Display(handle) => format!("capture-api=dxgi monitor-handle={handle}"),
            Target::Window { handle, .. } => {
                format!("capture-api=wgc window-handle={handle} window-capture-mode=default")
            }
        };
        format!(
            "d3d11screencapturesrc name=capture {source} show-cursor=true ! video/x-raw(memory:D3D11Memory),framerate={fps}/1 ! queue max-size-buffers=2 max-size-time=0 max-size-bytes=0 leaky=downstream ! d3d11convert add-borders=true ! video/x-raw(memory:D3D11Memory),format=NV12,width={width},height={height},pixel-aspect-ratio=1/1 ! {encoder} name=encoder {options}"
        )
    }

    pub fn is_window(&self) -> bool {
        matches!(self.target, Target::Window { .. })
    }

    pub fn valid(&self) -> bool {
        match self.target {
            #[cfg(target_os = "linux")]
            Target::Portal(ref p) => p.valid(),
            Target::Display(_) => true,
            Target::Window {
                handle,
                process,
                thread,
            } => window_owner(handle) == Some((process, thread)),
        }
    }

    #[cfg(windows)]
    pub fn selected(request: &Request) -> Result<Self> {
        use windows_sys::Win32::{
            Foundation::{HWND, POINT, RECT},
            Graphics::{
                Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
                Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONULL, MONITORINFO, MonitorFromPoint},
            },
            UI::WindowsAndMessaging::{
                GA_ROOT, GetAncestor, GetDesktopWindow, GetShellWindow, IsIconic, IsWindowVisible,
            },
        };
        let (target, w, h) = match request.source {
            Source::Window { handle } => {
                let hwnd = handle.get() as usize as HWND;
                let (process, thread) =
                    window_owner(handle).ok_or_else(|| anyhow::anyhow!("Window closed"))?;
                let mut rect = RECT::default();
                unsafe {
                    ensure!(
                        hwnd != GetDesktopWindow()
                            && hwnd != GetShellWindow()
                            && GetAncestor(hwnd, GA_ROOT) == hwnd
                            && IsWindowVisible(hwnd) != 0
                            && IsIconic(hwnd) == 0,
                        "Window unavailable"
                    );
                    ensure!(
                        DwmGetWindowAttribute(
                            hwnd,
                            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                            (&raw mut rect).cast(),
                            std::mem::size_of::<RECT>() as u32
                        ) >= 0,
                        "Missing window bounds"
                    );
                }
                (
                    Target::Window {
                        handle,
                        process,
                        thread,
                    },
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                )
            }
            Source::Display {
                x,
                y,
                width,
                height,
            } => {
                let handle = unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL) };
                let mut info = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                ensure!(
                    !handle.is_null() && unsafe { GetMonitorInfoW(handle, &mut info) } != 0,
                    "Display unavailable"
                );
                let rect = info.rcMonitor;
                let w = rect.right - rect.left;
                let h = rect.bottom - rect.top;
                ensure!(w == width && h == height, "Display changed");
                (Target::Display(handle as usize), w, h)
            }
        };
        Self::new(
            target,
            w.try_into()?,
            h.try_into()?,
            request.limit,
            request.fps,
        )
    }
    #[cfg(not(windows))]
    pub fn selected(_: &Request) -> Result<Self> {
        anyhow::bail!("Windows required")
    }
}

#[cfg(windows)]
fn window_owner(handle: NonZeroU32) -> Option<(u32, u32)> {
    use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::GetWindowThreadProcessId};
    let mut process = 0;
    let thread = unsafe { GetWindowThreadProcessId(handle.get() as usize as HWND, &mut process) };
    (thread != 0 && process != 0).then_some((process, thread))
}

#[cfg(not(windows))]
fn window_owner(_: NonZeroU32) -> Option<(u32, u32)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn display_request_requires_explicit_target() {
        let mut data = serde_json::json!({"kind":"display","x":-1720,"y":720,"width":3440,"height":1440,"token":"test","limit":1440,"fps":60});
        let request: Request = serde_json::from_value(data.clone()).unwrap();
        assert!(matches!(
            request.source,
            Source::Display {
                x: -1720,
                y: 720,
                width: 3440,
                height: 1440
            }
        ));
        data.as_object_mut().unwrap().remove("kind");
        assert!(serde_json::from_value::<Request>(data).is_err());
    }

    #[test]
    fn desktop_presets() {
        for h in [720, 1080, 1440] {
            for fps in [30, 60] {
                let c = Capture::new(Target::Display(77), 3440, 1440, h, fps).unwrap();
                let p = c.pipeline("encoder", "");
                assert!(p.contains("monitor-handle=77"));
                assert_eq!((c.width, c.height), (3440 * h / 1440 & !1, h));
                assert!(p.contains(&format!("framerate={fps}/1")));
            }
        }
        assert_eq!(
            Capture::new(Target::Display(1), 1920, 1080, 1440, 60)
                .unwrap()
                .height,
            1080
        );
        assert!(Capture::new(Target::Display(0), 3440, 1440, 1440, 60).is_err());
        assert!(Capture::new(Target::Display(1), 3440, 1440, 1440, 90).is_err());
    }

    #[test]
    fn window_request_is_unambiguous() {
        let mut data = serde_json::json!({"kind":"window","handle":12345,"token":"test","limit":1440,"fps":60});
        let request: Request = serde_json::from_value(data.clone()).unwrap();
        let Source::Window { handle } = request.source else {
            panic!()
        };
        let c = Capture::new(
            Target::Window {
                handle,
                process: 1,
                thread: 2,
            },
            1921,
            1081,
            request.limit,
            request.fps,
        )
        .unwrap();
        let pipeline = c.pipeline("encoder", "");
        assert!(pipeline.contains("capture-api=wgc window-handle=12345"));
        assert!(!pipeline.contains("monitor") && !pipeline.contains("dxgi"));
        assert!(pipeline.contains("width=1920,height=1080"));
        for height in [720, 1080, 1440] {
            for fps in [30, 60] {
                let window = Capture::new(
                    Target::Window {
                        handle,
                        process: 1,
                        thread: 2,
                    },
                    3440,
                    1440,
                    height,
                    fps,
                )
                .unwrap();
                assert!(window.is_window());
                assert_eq!(
                    (window.width, window.height),
                    ((3440 * height / 1440) & !1, height)
                );
                assert_eq!(
                    window.kbps,
                    Capture::new(Target::Display(77), 3440, 1440, height, fps)
                        .unwrap()
                        .kbps
                );
            }
        }
        for handle in [
            serde_json::json!(0),
            serde_json::json!(-1),
            serde_json::json!(4294967296u64),
            serde_json::json!("3 ! fakesink"),
        ] {
            data["handle"] = handle;
            assert!(serde_json::from_value::<Request>(data.clone()).is_err());
        }
        data["handle"] = serde_json::json!(123);
        data["x"] = serde_json::json!(0);
        assert!(serde_json::from_value::<Request>(data).is_err());
    }
}
