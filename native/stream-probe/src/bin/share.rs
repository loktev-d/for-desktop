#[path = "share/capture.rs"]
mod capture;
#[cfg(target_os = "linux")]
#[path = "share/linux.rs"]
mod linux;
#[cfg(target_os = "linux")]
#[path = "share/portal.rs"]
mod portal;
use anyhow::{Context, Result, bail, ensure};
use capture::Capture;
use livekit::{options::VideoEncoding, prelude::*};
use livekit_capture::{
    encoded::{EncodedVideoPump, EncodedVideoSource},
    sources::gstreamer::*,
};
use std::{env, fs, io, path::Path, time::Duration};
use stoyak_stream_probe::{ENCODERS, producer};

const ENDPOINT: &str = "wss://stoat.zz.dvp.flant.dev/livekit";

fn input() -> Result<String> {
    let mut line = String::new();
    ensure!(io::stdin().read_line(&mut line)? > 0, "Console closed");
    Ok(line.trim().to_owned())
}

async fn source(
    mode: &str,
    monitor: i32,
    desktop: Option<&Capture>,
) -> Result<GStreamerVideoSource> {
    let mut producers = Vec::new();
    if cfg!(target_os = "macos") && mode == "synthetic" {
        producers.push(("vtenc_h264",String::from("videotestsrc is-live=true pattern=ball ! video/x-raw,format=NV12,width=3440,height=1440,framerate=60/1 ! vtenc_h264 name=encoder realtime=true allow-frame-reordering=false rate-control=cbr max-keyframe-interval=120 bitrate=12000")));
    } else {
        #[cfg(target_os = "linux")]
        let encoders = if mode == "portal" {
            linux::encoders()
        } else {
            ENCODERS.to_vec()
        };
        #[cfg(not(target_os = "linux"))]
        let encoders = ENCODERS;
        for (name, options) in encoders {
            if gst::ElementFactory::find(name).is_some() {
                producers.push((
                    name,
                    match desktop {
                        Some(c) => c.pipeline(name, options),
                        None => producer(mode, monitor, name, options)?,
                    },
                ));
            }
        }
    }
    for (name, description) in producers {
        ensure!(desktop.is_none_or(Capture::valid), "Window closed");
        let config = GStreamerVideoSourceConfig {
            pipeline: format!(
                "{description} ! h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au ! appsink name=lk_appsink sync=false"
            ),
            codec: None,
            resolution: None,
            rate_control: Some(GStreamerRateControlConfig {
                element: "encoder".into(),
                property: "bitrate".into(),
                unit: GStreamerBitrateUnit::KilobitsPerSecond,
            }),
        };
        match GStreamerVideoSource::new(config).await {
            Ok(s) => {
                println!("H.264 {name} {:?}", s.resolution());
                return Ok(s);
            }
            Err(err) => eprintln!("{name}: {err}"),
        }
    }
    bail!("No encoder started. Check driver, display and capture mode.")
}

async fn publish(token: &str, mode: &str, monitor: i32, desktop: Option<&Capture>) -> Result<()> {
    let mut config = RoomOptions::default();
    config.auto_subscribe = false;
    config.join_retries = 1;
    let (room, mut events) = Room::connect(ENDPOINT, token, config).await.map_err(|_| {
        anyhow::anyhow!("LiveKit connection failed. Check network and token expiry.")
    })?;
    let outcome = async {
        let pump = EncodedVideoPump::new(source(mode, monitor, desktop).await?);
        ensure!(desktop.is_none_or(Capture::valid), "Window closed");
        let mut options = pump.publish_options();
        options.source = TrackSource::Screenshare;
        options.video_encoding = Some(VideoEncoding {
            max_bitrate: desktop.map_or(12_000_000, |c| u64::from(c.kbps) * 1000),
            max_framerate: desktop.map_or(60.0, |c| c.fps as f64),
        });
        let track = LocalVideoTrack::create_video_track("Stoyak screen", pump.rtc_source());
        let running = pump.spawn()?;
        let publication = tokio::time::timeout(
            Duration::from_secs(30),
            room.local_participant()
                .publish_track(LocalTrack::Video(track), options),
        )
        .await??;
        ensure!(desktop.is_none_or(Capture::valid), "Window closed");
        if desktop.is_some() {
            println!("READY");
        } else {
            println!("LIVE. Press Enter to stop. Automatic stop after 30 minutes.");
        }
        let mut stop = tokio::task::spawn_blocking(input);
        let timeout = tokio::time::sleep(Duration::from_secs(1800));
        tokio::pin!(timeout);
        let mut check = tokio::time::interval(Duration::from_millis(250));
        loop {
            tokio::select! {
            _=&mut stop=>break,
            _=check.tick(), if desktop.is_some_and(Capture::needs_check)=> {
                if desktop.is_some_and(|capture| !capture.valid()) {break;}
            },
            _=&mut timeout, if desktop.is_none()=>break,
            _=running.finished()=>{running.join().await?;bail!("Source stopped");},
            event=events.recv()=>match event{
            Some(RoomEvent::Disconnected{..})|None=>bail!("LiveKit disconnected"),
            Some(RoomEvent::Reconnecting)=>println!("Reconnecting..."),
            Some(RoomEvent::Reconnected)=>println!("Reconnected."),
            _=>{}
            }
            }
        }
        running.stop();
        let unpublished = tokio::time::timeout(
            Duration::from_secs(5),
            room.local_participant().unpublish_track(&publication.sid()),
        )
        .await;
        let stats = tokio::time::timeout(Duration::from_secs(5), running.join())
            .await
            .context("Encoder shutdown timed out")??;
        println!("Stopped after {} frames", stats.frames_captured);
        unpublished.context("Screen unpublish timed out")??;
        Ok(())
    }
    .await;
    let _ = room.close().await;
    outcome
}

fn start(folder: &Path) -> Result<()> {
    let managed = env::args().nth(1).as_deref() == Some("--desktop");
    #[cfg(target_os = "linux")]
    if managed || env::args().nth(1).as_deref() == Some("--check-linux") {
        gst::init()?;
        if !managed {
            linux::check()?;
            println!(
                "PipeWire plugin available. H.264 encoder plugins: {:?}",
                linux::encoders()
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>()
            );
            return Ok(());
        }
        let rt = tokio::runtime::Runtime::new()?;
        let result = rt.block_on(linux::start());
        rt.shutdown_timeout(Duration::from_secs(1));
        return result;
    }
    let (token, mode, monitor, desktop) = if managed {
        let request: capture::Request = serde_json::from_str(&input()?)?;
        let capture = Capture::selected(&request)?;
        (request.token, "dxgi", -1, Some(capture))
    } else {
        println!("Stoyak Share 0.2.0 | Private LiveKit test | Video only");
        let token = fs::read_to_string(folder.join("stoyak-publish.token"))
            .context("Place stoyak-publish.token next to the executable")?;
        println!(
            "1  Share display via WGC\n2  Share display via DXGI\n3  Test animation only\nSelect mode and press Enter"
        );
        let mode = match input()?.as_str() {
            "1" => "wgc",
            "2" => "dxgi",
            "3" => "synthetic",
            _ => bail!("Cancelled"),
        };
        let monitor = if mode == "synthetic" {
            -1
        } else {
            println!("Display index (Enter = primary, or 0, 1, ...)");
            let value = input()?;
            let index = if value.is_empty() {
                -1
            } else {
                value.parse::<i32>()?
            };
            ensure!(index >= -1, "Invalid display");
            println!(
                "The entire selected screen will be sent to the test room. Type YES to start."
            );
            ensure!(input()? == "YES", "Cancelled");
            index
        };
        (token, mode, monitor, None)
    };
    #[cfg(windows)]
    unsafe {
        env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", folder.join("plugins"));
        env::set_var("GST_PLUGIN_PATH_1_0", "");
        env::set_var("GST_REGISTRY_FORK", "no");
        env::set_var("GST_REGISTRY_1_0", folder.join("gst-cache.bin"));
    }
    gst::init()?;
    if desktop.as_ref().is_some_and(Capture::is_window) {
        use gst::prelude::*;
        let src = gst::ElementFactory::make("d3d11screencapturesrc").build()?;
        ensure!(
            src.has_property("window-handle") && src.has_property("window-capture-mode"),
            "WGC unavailable"
        );
    }
    let rt = tokio::runtime::Runtime::new()?;
    let result = rt.block_on(publish(token.trim(), mode, monitor, desktop.as_ref()));
    rt.shutdown_timeout(Duration::from_secs(1));
    result
}

fn main() -> std::process::ExitCode {
    let result = env::current_exe()
        .map_err(anyhow::Error::from)
        .and_then(|path| start(path.parent().context("Missing directory")?));
    if let Err(e) = result {
        eprintln!("Error: {e:#}\nPress Enter to exit.");
        if env::args().len() == 1 {
            let _ = input();
        }
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
