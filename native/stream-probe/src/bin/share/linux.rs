use super::{
    capture::{Capture, bitrate},
    portal::{Cancelled, Portal},
};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;

const ENCODERS: [(&str, &str); 4] = [
    ("nvh264enc", "bframes=0 zerolatency=true rc-mode=cbr"),
    ("vah264enc", "b-frames=0 rate-control=cbr"),
    ("vah264lpenc", "b-frames=0 rate-control=cbr"),
    ("qsvh264enc", "b-frames=0 rate-control=cbr"),
];

const AV1_ENCODERS: [(&str, &str); 4] = [
    ("nvav1enc", "bframes=0 zerolatency=true rc-mode=cbr"),
    ("vaav1enc", "hierarchical-level=1 rate-control=cbr"),
    ("vaav1lpenc", "hierarchical-level=1 rate-control=cbr"),
    ("qsvav1enc", "rate-control=cbr"),
];

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Portal { limit: u32, fps: u32 },
}

pub fn check() -> Result<()> {
    for name in [
        "pipewiresrc",
        "queue",
        "videorate",
        "videoconvertscale",
        "h264parse",
        "appsink",
    ] {
        if gst::ElementFactory::find(name).is_none() {
            println!("DIAG stage=gstreamer reason=missing-element detail={name}");
            bail!("Missing GStreamer element: {name}");
        }
    }
    Ok(())
}

pub fn encoders() -> Vec<(&'static str, &'static str)> {
    ENCODERS
        .into_iter()
        .filter(|(name, _)| gst::ElementFactory::find(name).is_some())
        .collect()
}

fn available_av1(has: impl Fn(&str) -> bool) -> Vec<(&'static str, &'static str)> {
    if !has("av1parse") {
        return Vec::new();
    }
    AV1_ENCODERS
        .into_iter()
        .filter(|(name, _)| has(name))
        .collect()
}

pub fn av1_encoders() -> Vec<(&'static str, &'static str)> {
    available_av1(|name| gst::ElementFactory::find(name).is_some())
}

pub fn pipeline(source: &str, limit: u32, fps: u32, encoder: &str, options: &str) -> String {
    format!(
        "{source} ! queue max-size-buffers=2 max-size-time=0 max-size-bytes=0 leaky=downstream ! videorate drop-only=true max-rate={fps} ! videoconvertscale n-threads=4 add-borders=true ! video/x-raw,format=NV12,width=[2,4096,2],height=[2,{limit},2],pixel-aspect-ratio=1/1 ! {encoder} name=encoder {options}"
    )
}

pub async fn start() -> Result<()> {
    let Request::Portal { limit, fps } = serde_json::from_str(&super::input()?)?;
    let kbps = bitrate(limit, fps)?;
    check()?;
    if encoders().is_empty() && av1_encoders().is_empty() {
        println!("DIAG stage=encoder reason=no-hardware-encoder");
        bail!("No hardware H.264 or AV1 encoder available");
    }
    println!("DIAG stage=portal");
    let portal = match Portal::open().await {
        Ok(portal) => portal,
        Err(e) if e.is::<Cancelled>() => {
            println!("CANCELLED");
            return Ok(());
        }
        Err(e) => {
            println!("DIAG stage=portal reason=open-failed");
            return Err(e);
        }
    };
    let capture = Capture::from_portal(portal, limit, fps, kbps);
    let result = async {
        println!("PORTAL_READY");
        let token = tokio::task::spawn_blocking(super::input)
            .await
            .context("Reading screen token")??;
        ensure!(
            !token.is_empty() && token.len() <= 16384,
            "Missing screen token"
        );
        super::publish(&token, "portal", -1, Some(&capture)).await
    }
    .await;
    if !capture.valid() && result.is_err() {
        println!("CANCELLED");
    }
    capture.close().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn av1_requires_both_parser_and_hardware() {
        assert!(available_av1(|name| name != "av1parse").is_empty());
        assert!(
            available_av1(|name| matches!(name, "av1parse" | "av1enc" | "rav1enc" | "svtav1enc"))
                .is_empty()
        );
        let available = available_av1(|name| matches!(name, "av1parse" | "vaav1lpenc"));
        assert_eq!(available.len(), 1);
        assert_eq!(available[0].0, "vaav1lpenc");
    }

    #[test]
    fn only_portal_selection_allowed() {
        assert!(
            serde_json::from_str::<Request>(r#"{"kind":"portal","limit":1440,"fps":60}"#).is_ok()
        );
        assert!(
            serde_json::from_str::<Request>(r#"{"kind":"portal","limit":1440,"fps":60,"node":1}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<Request>(r#"{"kind":"display","limit":1440,"fps":60}"#).is_err()
        );
    }
    #[test]
    fn synthetic_capture() {
        use gst::prelude::*;
        gst::init().unwrap();
        check().unwrap();
        let (options, skipped) = stoyak_stream_probe::encoder_options(
            "x264enc",
            "b-frames=0 speed-preset=ultrafast",
            1800,
            30,
        )
        .unwrap();
        assert_eq!(skipped, ["b-frames"]);
        let launch = pipeline(
            "videotestsrc num-buffers=8 ! video/x-raw,width=3440,height=1440,framerate=60/1",
            720,
            30,
            "x264enc",
            &format!("{options} tune=zerolatency"),
        );
        let p = gst::parse::launch(&format!("{launch} ! h264parse ! fakesink name=sink"))
            .unwrap()
            .downcast::<gst::Pipeline>()
            .unwrap();
        p.set_state(gst::State::Playing).unwrap();
        let bus = p.bus().unwrap();
        let message = bus.timed_pop_filtered(
            gst::ClockTime::from_seconds(10),
            &[gst::MessageType::Eos, gst::MessageType::Error],
        );
        let caps = p
            .by_name("sink")
            .unwrap()
            .static_pad("sink")
            .unwrap()
            .current_caps();
        p.set_state(gst::State::Null).unwrap();
        assert_eq!(message.unwrap().type_(), gst::MessageType::Eos);
        let caps = caps.unwrap();
        let s = caps.structure(0).unwrap();
        assert_eq!(s.get::<i32>("height").unwrap(), 720);
        assert_eq!(s.get::<i32>("width").unwrap(), 1720);
        assert_eq!(
            s.get::<gst::Fraction>("framerate").unwrap(),
            gst::Fraction::new(30, 1)
        );
    }
}
