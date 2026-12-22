#[path = "share/capture.rs"]
mod capture;
#[path = "share/diagnostics.rs"]
mod diagnostics;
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
use stoyak_stream_probe::{AV1_ENCODERS, ENCODERS, encoder_options, producer};

const ENDPOINT: &str = "wss://stoat.zz.dvp.flant.dev/livekit";

fn input() -> Result<String> {
    let mut line = String::new();
    ensure!(io::stdin().read_line(&mut line)? > 0, "Console closed");
    Ok(line.trim().to_owned())
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Codec {
    Av1,
    H264,
}

impl Codec {
    fn parser(self) -> &'static str {
        match self {
            Self::Av1 => "av1parse ! video/x-av1,stream-format=obu-stream,alignment=tu",
            Self::H264 => {
                "h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au"
            }
        }
    }

    fn encoders(self, mode: &str) -> Vec<(&'static str, &'static str)> {
        #[cfg(target_os = "linux")]
        if mode == "portal" {
            return match self {
                Self::Av1 => linux::av1_encoders(),
                Self::H264 => linux::encoders(),
            };
        }
        let _ = mode;
        match self {
            Self::Av1 => AV1_ENCODERS.to_vec(),
            Self::H264 => ENCODERS.to_vec(),
        }
    }
}

fn requests_h264(identity: &str, targets: &str) -> bool {
    let Some(("zz-screen", rest)) = identity.split_once(':') else {
        return false;
    };
    let Some((owner, session)) = rest.split_once(':') else {
        return false;
    };
    !owner.is_empty() && !session.is_empty() && targets.split(',').any(|id| id == owner)
}

fn needs_h264(room: &Room) -> bool {
    let identity = room.local_participant().identity().to_string();
    room.remote_participants().values().any(|viewer| {
        viewer
            .attributes()
            .get("zz.h264")
            .is_some_and(|targets| requests_h264(&identity, targets))
    })
}

async fn source(
    mode: &str,
    monitor: i32,
    desktop: Option<&Capture>,
    codec: Codec,
) -> Result<GStreamerVideoSource> {
    if codec == Codec::Av1 && gst::ElementFactory::find("av1parse").is_none() {
        println!("DIAG stage=gstreamer reason=missing-element detail=av1parse");
        bail!("Missing AV1 parser");
    }
    let encoders = codec.encoders(mode);
    let synthetic = cfg!(target_os = "macos") && mode == "synthetic";
    let candidates = if synthetic {
        vec![("vtenc_h264", "")]
    } else {
        encoders
    };
    let (kbps, fps) = desktop.map_or((12000, 60), |c| (c.kbps, c.fps));
    for (name, options) in candidates {
        if desktop.is_some_and(|c| !c.valid()) {
            println!("DIAG stage=capture reason=source-closed");
            bail!("Window closed");
        }
        println!("DIAG stage=encoder encoder={name}");
        let description = if synthetic {
            String::from(
                "videotestsrc is-live=true pattern=ball ! video/x-raw,format=NV12,width=3440,height=1440,framerate=60/1 ! vtenc_h264 name=encoder realtime=true allow-frame-reordering=false rate-control=cbr max-keyframe-interval=120 bitrate=12000",
            )
        } else {
            let (filtered, skipped) = match encoder_options(name, options, kbps, fps) {
                Ok(valid) => valid,
                Err(reason) => {
                    println!("DIAG stage=encoder encoder={name} reason={reason}");
                    continue;
                }
            };
            for property in skipped {
                println!(
                    "DIAG stage=encoder encoder={name} reason=unsupported-property property={property}"
                );
            }
            match desktop {
                Some(c) => {
                    #[cfg(target_os = "linux")]
                    c.prepare_pipeline().await?;
                    c.pipeline(name, &filtered)
                }
                None => producer(mode, monitor, name, &filtered)?,
            }
        };
        println!("DIAG stage=pipeline encoder={name}");
        let config = GStreamerVideoSourceConfig {
            pipeline: format!(
                "{description} ! {} ! appsink name=lk_appsink sync=false",
                codec.parser()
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
                println!("DIAG stage=encoded encoder={name}");
                println!("{codec:?} {name} {:?}", s.resolution());
                return Ok(s);
            }
            Err(err) => {
                let reason = diagnostics::pipeline_reason(&err.to_string());
                println!("DIAG stage=pipeline encoder={name} reason={reason}");
                if desktop.is_none() {
                    eprintln!("{name}: {err}");
                }
            }
        }
    }
    println!("DIAG stage=encoder reason=all-encoders-failed");
    bail!("No encoder started. Check driver, display and capture mode.")
}

async fn start_track(
    room: &Room,
    mode: &str,
    monitor: i32,
    desktop: Option<&Capture>,
    codec: Codec,
) -> Result<(livekit_capture::pump::RunningPump, LocalTrackPublication)> {
    let pump = EncodedVideoPump::new(source(mode, monitor, desktop, codec).await?);
    if desktop.is_some_and(|c| !c.valid()) {
        println!("DIAG stage=capture reason=source-closed");
        bail!("Window closed");
    }
    let mut options = pump.publish_options();
    options.source = TrackSource::Screenshare;
    options.video_encoding = Some(VideoEncoding {
        max_bitrate: desktop.map_or(12_000_000, |c| u64::from(c.kbps) * 1000),
        max_framerate: desktop.map_or(60.0, |c| c.fps as f64),
    });
    let track = LocalVideoTrack::create_video_track("Stoyak screen", pump.rtc_source());
    let running = pump
        .spawn()
        .inspect_err(|_| println!("DIAG stage=pump reason=spawn-failed"))?;
    println!("DIAG stage=publish");
    let publication = tokio::time::timeout(
        Duration::from_secs(if codec == Codec::Av1 { 7 } else { 30 }),
        room.local_participant()
            .publish_track(LocalTrack::Video(track), options),
    )
    .await
    .inspect_err(|_| println!("DIAG stage=publish reason=publish-timeout"))?
    .inspect_err(|_| println!("DIAG stage=publish reason=publish-failed"))?;
    if desktop.is_some_and(|c| !c.valid()) {
        println!("DIAG stage=capture reason=source-closed");
        bail!("Window closed");
    }

    let mime = publication.mime_type();
    if codec == Codec::Av1 && !mime.is_empty() && !mime.eq_ignore_ascii_case("video/av1") {
        println!("DIAG stage=publish reason=codec-mismatch");
        running.stop();
        room.local_participant()
            .unpublish_track(&publication.sid())
            .await?;
        bail!("AV1 negotiation failed");
    }
    Ok((running, publication))
}

async fn publish(token: &str, mode: &str, monitor: i32, desktop: Option<&Capture>) -> Result<()> {
    let mut config = RoomOptions::default();
    config.auto_subscribe = false;
    config.join_retries = 1;
    println!("DIAG stage=connect");
    let (room, mut events) = Room::connect(ENDPOINT, token, config).await.map_err(|_| {
        println!("DIAG stage=connect reason=livekit-connect");
        anyhow::anyhow!("LiveKit connection failed. Check network and token expiry.")
    })?;
    let outcome = async {
        let mut codec = if desktop.is_none() {
            Codec::H264
        } else if needs_h264(&room) {
            println!("DIAG stage=codec reason=viewer-requires-h264 detail=h264");
            Codec::H264
        } else {
            Codec::Av1
        };
        let mut stop = None;
        let timeout = tokio::time::sleep(Duration::from_secs(1800));
        tokio::pin!(timeout);
        let mut check = tokio::time::interval(Duration::from_millis(250));
        loop {
            let attempt = start_track(&room, mode, monitor, desktop, codec).await;
            let (running, publication) = match attempt {
                Ok(track) => track,
                Err(_) if codec == Codec::Av1 && desktop.is_some_and(Capture::valid) => {
                    println!("DIAG stage=codec reason=av1-unavailable detail=h264");
                    codec = Codec::H264;
                    continue;
                }
                Err(error) => return Err(error),
            };
            let published = match codec {
                Codec::Av1 => "av1",
                Codec::H264 => "h264",
            };
            println!("DIAG stage=codec reason=published detail={published}");
            if stop.is_none() {
                if desktop.is_some() {
                    println!("READY");
                } else {
                    println!("LIVE. Press Enter to stop. Automatic stop after 30 minutes.");
                }
            }
            let input_task = stop.get_or_insert_with(|| tokio::task::spawn_blocking(input));
            let switch = loop {
                tokio::select! {
                    _ = &mut *input_task => break false,
                    _ = check.tick(), if desktop.is_some_and(Capture::needs_check) => {
                        if desktop.is_some_and(|capture| !capture.valid()) {break false;}
                    },
                    _ = &mut timeout, if desktop.is_none() => break false,
                    _ = running.finished() =>{
                        if codec == Codec::Av1 && desktop.is_some_and(Capture::valid) {
                            println!("DIAG stage=codec reason=av1-stopped detail=h264");
                            break true;
                        }
                        running.join().await?;
                        bail!("Source stopped");
                    },
                    event = events.recv() => match event {
                        Some(RoomEvent::Disconnected { .. }) | None => bail!("LiveKit disconnected"),
                        Some(RoomEvent::ParticipantAttributesChanged { .. }
                            | RoomEvent::ParticipantConnected(_)
                            | RoomEvent::Reconnected)
                            if codec == Codec::Av1 && needs_h264(&room) => {
                            println!("DIAG stage=codec reason=viewer-requires-h264 detail=h264");
                            break true;
                        }
                        _ => {}
                    }
                }
            };
            running.stop();
            tokio::time::timeout(
                Duration::from_secs(5),
                room.local_participant().unpublish_track(&publication.sid()),
            ).await.context("Screen unpublish timed out")??;
            let stats = tokio::time::timeout(Duration::from_secs(5), running.join())
                .await.context("Encoder shutdown timed out")?;
            if !switch {
                println!("Stopped after {} frames", stats?.frames_captured);
                return Ok(());
            }
            codec = Codec::H264;
        }
    }
    .await;
    let _ = room.close().await;
    outcome
}

fn start(folder: &Path) -> Result<()> {
    let managed = env::args().nth(1).as_deref() == Some("--desktop");
    #[cfg(target_os = "linux")]
    if managed || env::args().nth(1).as_deref() == Some("--check-linux") {
        gst::init().inspect_err(|_| println!("DIAG stage=gstreamer reason=init-failed"))?;
        if !managed {
            linux::check()?;
            println!(
                "PipeWire plugin available. AV1: {:?}, H.264: {:?}",
                linux::av1_encoders()
                    .iter()
                    .map(|(name, _)| name)
                    .collect::<Vec<_>>(),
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
        println!("DIAG stage=request");
        let request: capture::Request = serde_json::from_str(&input()?)
            .inspect_err(|_| println!("DIAG stage=request reason=invalid-request"))?;
        let capture = Capture::selected(&request).inspect_err(|e| {
            println!(
                "DIAG stage=capture reason={}",
                diagnostics::capture_reason(&e.to_string())
            )
        })?;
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
    gst::init().inspect_err(|_| println!("DIAG stage=gstreamer reason=init-failed"))?;
    if desktop.is_some() {
        for name in [
            "d3d11screencapturesrc",
            "d3d11convert",
            "queue",
            "h264parse",
            "appsink",
        ] {
            if gst::ElementFactory::find(name).is_none() {
                println!("DIAG stage=gstreamer reason=missing-element detail={name}");
                bail!("Missing GStreamer element: {name}");
            }
        }
    }
    if desktop.as_ref().is_some_and(Capture::is_window) {
        use gst::prelude::*;
        let src = gst::ElementFactory::make("d3d11screencapturesrc")
            .build()
            .inspect_err(|_| println!("DIAG stage=capture reason=source-create"))?;
        if !src.has_property("window-handle") || !src.has_property("window-capture-mode") {
            println!("DIAG stage=capture reason=wgc-unavailable");
            bail!("WGC unavailable");
        }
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
        if env::args().nth(1).as_deref() != Some("--desktop") {
            eprintln!("Error: {e:#}\nPress Enter to exit.");
        }
        if env::args().len() == 1 {
            let _ = input();
        }
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}

#[cfg(test)]
mod codec_tests {
    use super::*;
    #[test]
    fn only_downgrade_the_requested_stream() {
        let id = "zz-screen:abc:session";
        assert!(requests_h264(id, "xyz,abc"));
        assert!(!requests_h264(id, "abcd,ab"));
        assert!(!requests_h264(id, ""));
        assert!(!requests_h264("abc", "abc"));
    }
    #[tokio::test]
    #[ignore = "requires the GStreamer rav1e test plugin"]
    async fn publish_av1_without_simulcast() {
        gst::init().unwrap();
        let config = GStreamerVideoSourceConfig {
            pipeline: format!(
                "videotestsrc num-buffers=10 ! video/x-raw,format=I420,width=320,height=180,framerate=30/1 ! rav1enc name=encoder ! {} ! appsink name=lk_appsink sync=false",
                Codec::Av1.parser()
            ),
            codec: None,
            resolution: None,
            rate_control: None,
        };
        let source = GStreamerVideoSource::new(config).await.unwrap();
        let options = EncodedVideoPump::new(source).publish_options();
        assert_eq!(options.video_codec, livekit::options::VideoCodec::AV1);
        assert!(!options.simulcast);
    }
}
