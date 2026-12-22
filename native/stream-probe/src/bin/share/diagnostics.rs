pub fn pipeline_reason(error: &str) -> &'static str {
    let text = error.to_ascii_lowercase();
    for (message, code) in [
        ("no property", "unknown-property"),
        ("could not set property", "invalid-property"),
        ("no element", "missing-element"),
        ("could not link", "link-failed"),
        ("not-negotiated", "caps-negotiation"),
        ("not negotiated", "caps-negotiation"),
        ("failed to create pipeline", "pipeline-parse"),
        ("failed to start pipeline", "pipeline-start"),
        ("no data during stream discovery", "first-frame-timeout"),
        ("end of stream before", "early-eos"),
        ("declare no resolution", "no-resolution"),
        ("access denied", "access-denied"),
        ("permission denied", "access-denied"),
        ("device removed", "device-removed"),
        ("out of memory", "out-of-memory"),
        ("failed to open", "open-failed"),
        ("failed to initialize", "init-failed"),
        ("failed to encode", "encode-failed"),
        ("internal data stream error", "data-stream"),
    ] {
        if text.contains(message) {
            return code;
        }
    }
    "pipeline-error"
}

pub fn capture_reason(error: &str) -> &'static str {
    match error {
        "Window closed" => "window-closed",
        "Window unavailable" => "window-unavailable",
        "Missing window bounds" => "window-bounds",
        "Display DPI unavailable" => "display-dpi-unavailable",
        "Display not found" => "display-not-found",
        "Display info unavailable" => "display-info-unavailable",
        "Display position mismatch" => "display-position-mismatch",
        "Display size mismatch" => "display-size-mismatch",
        "Unsupported preset" => "unsupported-preset",
        "Invalid capture dimensions" | "Unsupported dimensions" => "invalid-dimensions",
        _ => "capture-failed",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn report_only_safe_categories() {
        assert_eq!(
            pipeline_reason(
                "failed to create pipeline: no property \"b-frames\" in element amfh264enc"
            ),
            "unknown-property"
        );
        assert_eq!(
            pipeline_reason("pipeline produced no data during stream discovery"),
            "first-frame-timeout"
        );
        assert_eq!(
            pipeline_reason("private device and title"),
            "pipeline-error"
        );
        assert_eq!(
            capture_reason("Display size mismatch"),
            "display-size-mismatch"
        );
        assert_eq!(capture_reason("private window name"), "capture-failed");
    }
}
