use anyhow::{Result, bail};
pub const ENCODERS: [(&str, &str); 3] = [
    ("nvd3d11h264enc", "bframes=0 zerolatency=true rc-mode=cbr"),
    ("amfh264enc", "b-frames=0"),
    ("qsvh264enc", "b-frames=0"),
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
        "{source} ! queue max-size-buffers=2 max-size-time=0 max-size-bytes=0 leaky=downstream ! d3d11convert ! video/x-raw(memory:D3D11Memory),format=NV12 ! {encoder} name=encoder bitrate=12000 gop-size=120 {options}"
    ))
}
