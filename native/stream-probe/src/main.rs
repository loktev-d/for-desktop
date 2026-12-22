use anyhow::{Context, Result, bail, ensure};
use gst::prelude::*;
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, Write},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use stoyak_stream_probe::{ENCODERS, encoder_options, producer};
fn pipeline(mode: &str, monitor: i32, encoder: &str, options: &str) -> Result<String> {
    Ok(format!(
        "{} ! video/x-h264,alignment=au ! fakesink sync=false async=false",
        producer(mode, monitor, encoder, options)?
    ))
}

#[derive(Default)]
struct Stream {
    caps: String,
    frames: Vec<(Duration, usize)>,
}
impl Stream {
    fn report(&self, start: Duration, end: Duration) -> Value {
        let first = self.frames.partition_point(|(t, _)| *t < start);
        let last = self.frames.partition_point(|(t, _)| *t < end);
        let frames = &self.frames[first..last];
        let mut gaps: Vec<_> = self.frames[first.saturating_sub(1)..last]
            .windows(2)
            .map(|p| (p[1].0 - p[0].0).as_micros() as u64)
            .collect();
        gaps.sort_unstable();
        let seconds = (end - start).as_secs_f64();
        let bytes = frames.iter().map(|f| f.1).sum::<usize>();
        let p95 = (gaps.len() * 95).div_ceil(100).saturating_sub(1);
        let mbps = (bytes > 0).then(|| (bytes as f64 * 8.0 / seconds / 1000.0).round() / 1000.0);
        json!({
            "frames": frames.len(),
            "fps": (frames.len() as f64 * 100.0 / seconds).round() / 100.0,
            "gap_p95_ms": gaps.get(p95).map(|n| *n as f64 / 1000.0),
            "gap_max_ms": gaps.last().map(|n| *n as f64 / 1000.0),
            "gaps_over_25ms": gaps.iter().filter(|n| **n > 25000).count(),
            "mbps": mbps
        })
    }
}

type Tracks = [Stream; 3];

fn sample(data: &Tracks, start: Duration, end: Duration) -> Value {
    let count = |index: usize| data[index].frames.partition_point(|(t, _)| *t < end) as i64;
    json!({
        "capture": data[0].report(start,end),
        "encoder_input": data[1].report(start,end),
        "h264": data[2].report(start,end),
        "capture_minus_input_total": count(0) - count(1),
        "input_minus_output_total": count(1) - count(2)
    })
}

struct Running(gst::Pipeline);
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.set_state(gst::State::Null);
    }
}

fn measure(description: &str, seconds: u64, log: &mut Value) -> Result<()> {
    let pipe = Running(
        gst::parse::launch(description)?
            .downcast::<gst::Pipeline>()
            .map_err(|_| anyhow::anyhow!("No pipeline"))?,
    );
    let bus = pipe.0.bus().context("No bus")?;
    let tracks = Arc::new(Mutex::new(Tracks::default()));
    let clock = Instant::now();
    for (index, (element, port)) in [("capture", "src"), ("encoder", "sink"), ("encoder", "src")]
        .into_iter()
        .enumerate()
    {
        let pad = pipe
            .0
            .by_name(element)
            .and_then(|e| e.static_pad(port))
            .context("Missing measurement pad")?;
        let tracks = tracks.clone();
        pad.add_probe(gst::PadProbeType::BUFFER, move |pad, info| {
            if let Some(buf) = info.buffer() {
                let now = clock.elapsed();
                let mut data = tracks.lock().unwrap();
                let stream = &mut data[index];
                if stream.frames.is_empty() {
                    stream.caps = pad
                        .current_caps()
                        .map(|c| c.to_string())
                        .unwrap_or_default();
                }
                stream
                    .frames
                    .push((now, if index == 2 { buf.size() } else { 0 }));
            }
            gst::PadProbeReturn::Ok
        })
        .context("Failed to install probe")?;
    }
    pipe.0.set_state(gst::State::Playing)?;
    let mut start = None;
    let mut rows = vec![];
    loop {
        if let Some(msg) = bus.timed_pop(gst::ClockTime::from_mseconds(50)) {
            match msg.view() {
                gst::MessageView::Error(e) => {
                    log["per_second"] = Value::Array(rows);
                    bail!(
                        "{} {:?} {:?}",
                        e.error(),
                        e.src().map(|s| s.name()),
                        e.debug()
                    )
                }
                gst::MessageView::Warning(w) => {
                    let warnings = log["warnings"].as_array_mut().unwrap();
                    if warnings.len() < 20 {
                        warnings.push(json!(w.error().to_string()));
                    }
                }
                gst::MessageView::Eos(_) => bail!("Unexpected end of stream"),
                _ => {}
            }
        }
        let data = tracks.lock().unwrap();
        let now = clock.elapsed();
        let Some((last, _)) = data[2].frames.last() else {
            ensure!(
                now < Duration::from_secs(12),
                "No H.264 output within 12 seconds (capture {}, encoder input {})",
                data[0].frames.len(),
                data[1].frames.len()
            );
            continue;
        };
        let base = *start.get_or_insert_with(|| {
            log["caps"] =
                json!({"capture":data[0].caps,"encoder_input":data[1].caps,"h264":data[2].caps});
            log["first_h264_ms"] = json!(data[2].frames[0].0.as_millis());
            println!("{}\nMeasuring after 2 seconds of warmup...", data[0].caps);
            data[2].frames[0].0 + Duration::from_secs(2)
        });
        let n = rows.len() as u64 + 1;
        let end = base + Duration::from_secs(n);
        if now >= end {
            let row = sample(&data, end - Duration::from_secs(1), end);
            let stalled = now.saturating_sub(*last) > Duration::from_secs(5);
            let done = n == seconds || stalled;
            if done {
                log["summary"] = sample(&data, base, end);
            }
            drop(data);
            println!(
                "{n:3}/{seconds}  capture {}  input {}  H264 {} fps  {} Mbps",
                row["capture"]["frames"],
                row["encoder_input"]["frames"],
                row["h264"]["frames"],
                row["h264"]["mbps"]
            );
            rows.push(row);
            if done {
                log["per_second"] = Value::Array(rows);
                ensure!(!stalled, "H.264 output stalled");
                return Ok(());
            }
        }
    }
}
fn prompt() -> Result<String> {
    let mut s = String::new();
    io::stdin().read_line(&mut s)?;
    Ok(s.trim().to_owned())
}

fn run(interactive: bool) -> Result<()> {
    let folder = env::current_exe()?
        .parent()
        .context("No executable folder")?
        .to_owned();
    let args: Vec<_> = env::args().skip(1).collect();
    let mode = if interactive {
        println!(
            "Stoyak Stream Probe 0.1.0\nLocal benchmark only. No recording, audio or network.\n1 - DXGI (primary display)\n2 - Windows Graphics Capture (primary display)\n3 - Synthetic 3440x1440 (no capture)\nChoose 1, 2 or 3 and press Enter."
        );
        match prompt()?.as_str() {
            "1" => "dxgi",
            "2" => "wgc",
            "3" => "synthetic",
            _ => bail!("Invalid selection"),
        }
    } else {
        args[0].as_str()
    };
    let seconds = args
        .get(1)
        .map(|s| s.parse::<u64>())
        .transpose()?
        .unwrap_or(60);
    let monitor = args
        .get(2)
        .map(|s| s.parse::<i32>())
        .transpose()?
        .unwrap_or(-1);
    let preferred = args.get(3).map(String::as_str).unwrap_or("auto");
    ensure!(
        matches!(mode, "dxgi" | "wgc" | "synthetic")
            && (1..=300).contains(&seconds)
            && monitor >= -1
            && args.len() <= 4
            && (preferred == "auto" || ENCODERS.iter().any(|e| e.0 == preferred)),
        "Usage: stoyak-stream-probe dxgi|wgc|synthetic [seconds 1..300] [monitor -1 or zero-based] [auto|nvd3d11h264enc|amfh264enc|qsvh264enc]"
    );
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let file = folder.join(format!("stoyak-{mode}-{stamp}.txt"));
    println!("Report: {}", file.display());
    let mut log = json!({"version":env!("CARGO_PKG_VERSION"),"mode":mode,"monitor":monitor,"seconds":seconds,"fps_target":60,"kbps_target":12000,"attempts":[]});
    let save = |log: &Value| -> Result<()> {
        fs::write(&file, serde_json::to_string_pretty(log)?)?;
        Ok(())
    };
    save(&log)?;
    #[cfg(windows)]
    unsafe {
        env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", folder.join("plugins"));
        env::set_var("GST_PLUGIN_PATH_1_0", "");
        env::set_var("GST_REGISTRY_FORK", "no");
        env::set_var(
            "GST_REGISTRY_1_0",
            env::temp_dir().join(format!("stoyak-{stamp}.bin")),
        );
    }
    let result = gst::init();
    #[cfg(windows)]
    let _ = fs::remove_file(env::temp_dir().join(format!("stoyak-{stamp}.bin")));
    if let Err(e) = result {
        log["error"] = json!(e.to_string());
        save(&log)?;
        bail!("{e}");
    }
    log["gstreamer"] = json!(gst::version_string().to_string());
    if interactive {
        println!("Switch to the game now. Starting in 8 seconds.");
        std::thread::sleep(Duration::from_secs(8));
    }
    for (name, options) in ENCODERS {
        if preferred != "auto" && name != preferred {
            continue;
        }
        println!("Trying {name}...");
        let mut attempt = json!({"encoder":name,"warnings":[]});
        let result = match encoder_options(name, options, 12000, 60) {
            Ok((filtered, skipped)) => {
                let description = pipeline(mode, monitor, name, &filtered)?;
                attempt["pipeline"] = json!(description);
                attempt["skipped_options"] = json!(skipped);
                measure(&description, seconds, &mut attempt)
            }
            Err(reason) => Err(anyhow::anyhow!(reason)),
        };
        let started = attempt.get("first_h264_ms").is_some();
        if let Err(e) = &result {
            eprintln!("{e:#}");
            attempt["error"] = json!(format!("{e:#}"));
        }
        log["attempts"].as_array_mut().unwrap().push(attempt);
        save(&log)?;
        if result.is_ok() || started {
            return result;
        }
    }
    bail!("No working hardware encoder. See report.")
}

fn main() -> std::process::ExitCode {
    let interactive = env::args_os().len() == 1;
    let status = match run(interactive) {
        Ok(()) => {
            println!("Done.");
            std::process::ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("Error: {e:#}");
            std::process::ExitCode::FAILURE
        }
    };
    if interactive {
        println!("Press Enter to close.");
        let _ = io::stdout().flush();
        let _ = prompt();
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundaries() {
        let s = Stream {
            caps: String::new(),
            frames: vec![
                (Duration::from_millis(990), 1),
                (Duration::from_millis(1010), 1000000),
                (Duration::from_secs(2), 2),
            ],
        };
        let r = s.report(Duration::from_secs(1), Duration::from_secs(2));
        assert_eq!(r["frames"], 1);
        assert_eq!(r["mbps"], 8.0);
        assert_eq!(r["gap_p95_ms"], 20.0);
        assert_eq!(
            s.report(Duration::from_secs(3), Duration::from_secs(4))["gap_max_ms"],
            Value::Null
        );
    }
    #[test]
    fn hardware_paths() {
        for (name, opts) in ENCODERS {
            for mode in ["dxgi", "wgc", "synthetic"] {
                let p = pipeline(mode, -1, name, &format!("bitrate=12000 {opts}")).unwrap();
                assert!(p.contains("video/x-raw(memory:D3D11Memory),format=NV12"));
                assert!(p.contains("bitrate=12000"));
                assert_eq!(p.contains("d3d11screencapturesrc"), mode != "synthetic");
            }
        }
    }
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn local_h264() {
        gst::init().unwrap();
        let mut report = json!({"warnings":[]});
        measure("videotestsrc name=capture is-live=true pattern=ball ! video/x-raw,format=NV12,width=3440,height=1440,framerate=60/1 ! vtenc_h264 name=encoder realtime=true allow-frame-reordering=false bitrate=12000 ! video/x-h264,alignment=au ! fakesink sync=false async=false",3,&mut report).unwrap();
        println!("{}", report["summary"]);
        assert_eq!(report["per_second"].as_array().unwrap().len(), 3);
        assert!(report["summary"]["h264"]["mbps"].as_f64().unwrap() > 0.);
    }
}
