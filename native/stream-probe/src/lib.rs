use anyhow::{Result, bail};
use gst::{glib, prelude::*};

pub const ENCODERS: [(&str, &str); 3] = [
    ("nvd3d11h264enc", "bframes=0 zerolatency=true rc-mode=cbr"),
    ("amfh264enc", "b-frames=0"),
    ("qsvh264enc", "b-frames=0"),
];

pub const AV1_ENCODERS: [(&str, &str); 3] = [
    ("nvd3d11av1enc", "bframes=0 zerolatency=true rc-mode=cbr"),
    ("amfav1enc", "usage=low-latency rate-control=cbr"),
    ("qsvav1enc", "rate-control=cbr"),
];

pub fn producer(mode: &str, monitor: i32, encoder: &str, options: &str) -> Result<String> {
    let source = match mode {
        "dxgi" | "wgc" => format!(
            "d3d11screencapturesrc name=capture capture-api={mode} monitor-index={monitor} show-cursor=true ! video/x-raw(memory:D3D11Memory),framerate=60/1"
        ),
        "synthetic" => String::from(
            "videotestsrc name=capture is-live=true pattern=ball ! video/x-raw,format=NV12,width=3440,height=1440,framerate=60/1 ! d3d11upload",
        ),
        _ => bail!("Expected dxgi, wgc or synthetic"),
    };
    Ok(format!(
        "{source} ! queue max-size-buffers=2 max-size-time=0 max-size-bytes=0 leaky=downstream ! d3d11convert ! video/x-raw(memory:D3D11Memory),format=NV12 ! {encoder} name=encoder {options}"
    ))
}

fn supports(spec: &glib::ParamSpec, value: &str) -> bool {
    let flags = spec.flags();
    if !flags.contains(glib::ParamFlags::WRITABLE)
        || flags.contains(glib::ParamFlags::CONSTRUCT_ONLY)
    {
        return false;
    }
    if let Some(p) = spec.downcast_ref::<glib::ParamSpecEnum>() {
        return p.enum_class().value_by_nick(value).is_some();
    }
    if spec.is::<glib::ParamSpecBoolean>() {
        return matches!(value, "true" | "false");
    }
    let Ok(number) = value.parse::<i128>() else {
        return false;
    };
    macro_rules! in_range {
        ($ty:ty) => {
            spec.downcast_ref::<$ty>().is_some_and(|p| {
                (i128::from(p.minimum())..=i128::from(p.maximum())).contains(&number)
            })
        };
    }
    in_range!(glib::ParamSpecUInt)
        || in_range!(glib::ParamSpecInt)
        || in_range!(glib::ParamSpecUInt64)
        || in_range!(glib::ParamSpecInt64)
}

fn filter_options(
    kbps: u32,
    options: &str,
    find: impl Fn(&str) -> Option<glib::ParamSpec>,
) -> Result<(String, Vec<String>), &'static str> {
    if !find("bitrate").is_some_and(|p| supports(&p, &kbps.to_string())) {
        return Err("bitrate-unsupported");
    }
    let mut filtered = format!("bitrate={kbps}");
    let mut skipped = Vec::new();
    for option in options.split_ascii_whitespace() {
        let (key, value) = option.split_once('=').expect("static encoder option");
        if find(key).is_some_and(|p| supports(&p, value)) {
            filtered.push(' ');
            filtered.push_str(option);
        } else {
            skipped.push(key.to_owned());
        }
    }
    Ok((filtered, skipped))
}

fn gop_property(name: &str) -> &'static str {
    match name {
        "vah264enc" | "vah264lpenc" | "vaav1enc" | "vaav1lpenc" | "x264enc" => "key-int-max",
        _ => "gop-size",
    }
}

pub fn encoder_options(
    name: &str,
    options: &str,
    kbps: u32,
    fps: u32,
) -> Result<(String, Vec<String>), &'static str> {
    let factory = gst::ElementFactory::find(name).ok_or("encoder-missing")?;
    let encoder = factory.create().build().map_err(|_| "encoder-create")?;
    let gop = gop_property(name);
    filter_options(kbps, &format!("{gop}={} {options}", fps * 2), |key| {
        encoder.find_property(key)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn property(key: &str) -> Option<glib::ParamSpec> {
        match key {
            "bitrate" => Some(
                glib::ParamSpecUInt::builder("bitrate")
                    .maximum(12000)
                    .build(),
            ),
            "gop-size" => Some(glib::ParamSpecInt::builder("gop-size").maximum(120).build()),
            "zerolatency" => Some(glib::ParamSpecBoolean::builder("zerolatency").build()),
            _ => None,
        }
    }

    #[test]
    fn hardware_av1_options_survive_missing_optional_controls() {
        for (name, settings) in AV1_ENCODERS {
            let options = format!("{}=120 {settings}", gop_property(name));
            let (filtered, skipped) = filter_options(12000, &options, property).unwrap();
            assert!(filtered.starts_with("bitrate=12000 gop-size=120"));
            assert!(!skipped.is_empty());
            let pipeline = producer("wgc", 0, name, &filtered).unwrap();
            assert!(pipeline.contains(&format!("! {name} name=encoder {filtered}")));
            assert!(!pipeline.contains("h264"));
        }
        assert_eq!(gop_property("vaav1enc"), "key-int-max");
        assert_eq!(gop_property("vaav1lpenc"), "key-int-max");
    }

    #[test]
    fn optional_b_frames_may_be_absent() {
        let (options, skipped) = filter_options(6000, "gop-size=120 b-frames=0", property).unwrap();
        assert_eq!(options, "bitrate=6000 gop-size=120");
        assert_eq!(skipped, ["b-frames"]);
        let (options, skipped) = filter_options(6000, "b-frames=0", |key| match key {
            "b-frames" => Some(glib::ParamSpecInt::builder("b-frames").maximum(3).build()),
            _ => property(key),
        })
        .unwrap();
        assert_eq!(options, "bitrate=6000 b-frames=0");
        assert!(skipped.is_empty());
    }

    #[test]
    fn invalid_numeric_and_read_only_properties_are_never_passed() {
        let (options, skipped) = filter_options(
            12000,
            "gop-size=121 b-frames=0 zerolatency=true",
            |key| match key {
                "b-frames" => Some(glib::ParamSpecInt::builder("b-frames").read_only().build()),
                _ => property(key),
            },
        )
        .unwrap();
        assert_eq!(options, "bitrate=12000 zerolatency=true");
        assert_eq!(skipped, ["gop-size", "b-frames"]);
        assert_eq!(
            filter_options(12001, "", property).unwrap_err(),
            "bitrate-unsupported"
        );
        assert_eq!(
            filter_options(12000, "", |_| None).unwrap_err(),
            "bitrate-unsupported"
        );
        assert_eq!(
            filter_options(12000, "", |_| Some(
                glib::ParamSpecUInt::builder("bitrate")
                    .construct_only()
                    .build()
            ))
            .unwrap_err(),
            "bitrate-unsupported"
        );
    }

    #[test]
    fn validates_runtime_enum_nicks() {
        gst::init().unwrap();
        let source = gst::ElementFactory::make("videotestsrc").build().unwrap();
        let pattern = source.find_property("pattern").unwrap();
        assert!(supports(&pattern, "ball"));
        assert!(!supports(&pattern, "cbr"));
        assert_eq!(
            encoder_options("missing-stoyak-test-encoder", "", 12000, 60).unwrap_err(),
            "encoder-missing"
        );
    }
}
