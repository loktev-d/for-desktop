#[cfg(windows)]
use anyhow::Context;
use anyhow::{Result, ensure};
use serde_json::Value;

pub struct Capture {
    handle: usize,
    width: u32,
    height: u32,
    pub fps: u32,
    pub kbps: u32,
}

impl Capture {
    fn new(handle: usize, w: u32, h: u32, limit: u32, fps: u32) -> Result<Self> {
        ensure!(
            handle != 0 && (2..=32768).contains(&w) && (2..=32768).contains(&h),
            "Missing display"
        );
        let kbps = match (limit, fps) {
            (720, 30) => 1800,
            (720, 60) => 3000,
            (1080, 30) => 4500,
            (1080, 60) => 6000,
            (1440, 30) => 8000,
            (1440, 60) => 12000,
            _ => anyhow::bail!("Unsupported preset"),
        };
        let height = h.min(limit) & !1;
        let width = (w * height / h) & !1;
        ensure!(width >= 2 && width <= 4096, "Unsupported dimensions");
        Ok(Self {
            handle,
            width,
            height,
            fps,
            kbps,
        })
    }
    pub fn pipeline(&self, encoder: &str, options: &str) -> String {
        let Self {
            handle,
            width,
            height,
            fps,
            kbps,
        } = self;
        format!(
            "d3d11screencapturesrc name=capture capture-api=dxgi monitor-handle={handle} show-cursor=true ! video/x-raw(memory:D3D11Memory),framerate={fps}/1 ! queue max-size-buffers=2 max-size-time=0 max-size-bytes=0 leaky=downstream ! d3d11convert ! video/x-raw(memory:D3D11Memory),format=NV12,width={width},height={height} ! {encoder} name=encoder bitrate={kbps} gop-size={} {options}",
            fps * 2
        )
    }
    #[cfg(windows)]
    pub fn selected(data: &Value) -> Result<Self> {
        use windows_sys::Win32::{
            Foundation::POINT,
            Graphics::Gdi::{
                GetMonitorInfoW, MONITOR_DEFAULTTONULL, MONITORINFO, MonitorFromPoint,
            },
        };
        let coord = |name: &str| -> Result<i32> {
            Ok(data[name]
                .as_i64()
                .context("Missing coordinate")?
                .try_into()?)
        };
        let point = POINT {
            x: coord("x")?,
            y: coord("y")?,
        };
        let handle = unsafe { MonitorFromPoint(point, MONITOR_DEFAULTTONULL) };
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
        ensure!(
            w == coord("width")? && h == coord("height")?,
            "Display changed"
        );
        Self::new(
            handle as usize,
            w.try_into()?,
            h.try_into()?,
            coord("limit")?.try_into()?,
            coord("fps")?.try_into()?,
        )
    }
    #[cfg(not(windows))]
    pub fn selected(_: &Value) -> Result<Self> {
        anyhow::bail!("Windows required")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_presets() {
        for h in [720, 1080, 1440] {
            for fps in [30, 60] {
                let c = Capture::new(77, 3440, 1440, h, fps).unwrap();
                let p = c.pipeline("encoder", "");
                assert!(p.contains("monitor-handle=77"));
                assert_eq!((c.width, c.height), (3440 * h / 1440 & !1, h));
                assert!(p.contains(&format!("framerate={fps}/1")));
            }
        }
        assert_eq!(Capture::new(1, 1920, 1080, 1440, 60).unwrap().height, 1080);
        assert!(Capture::new(0, 3440, 1440, 1440, 60).is_err());
        assert!(Capture::new(1, 3440, 1440, 1440, 90).is_err());
    }
}
