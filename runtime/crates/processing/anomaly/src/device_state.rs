const RUNNING_TOKENS: &[&str] = &[
    "running", "run", "active", "on", "started", "start", "enabled", "enable",
    "operational", "operate", "ready", "online", "normal", "ok", "true", "1",
];

const IDLE_TOKENS: &[&str] = &[
    "idle", "standby", "paused", "pause", "stopped", "stop", "off", "inactive",
    "sleep", "sleeping", "waiting", "hold", "false", "0",
];

const FAULT_TOKENS: &[&str] = &[
    "fault", "failed", "failure", "error", "alarm", "trip", "tripped", "shutdown",
    "disabled", "offline", "critical", "bad", "uncertain", "warn", "warning", "2", "3",
];

const UNKNOWN_TOKENS: &[&str] = &["unknown", "na", "n/a", "none", "null", "undefined", "-1"];

pub fn normalize_device_state(protocol: &str, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return fallback_for_protocol(protocol).into();
    }

    if let Ok(b) = trimmed.parse::<bool>() {
        return if b { "running" } else { "idle" }.into();
    }

    if let Ok(n) = trimmed.parse::<f64>() {
        return normalize_numeric(protocol, n).into();
    }

    normalize_string(protocol, trimmed)
}

fn normalize_numeric(protocol: &str, value: f64) -> &'static str {
    if value == 0.0 {
        "idle"
    } else if value == 1.0 {
        "running"
    } else if value >= 2.0 {
        "fault"
    } else {
        fallback_for_protocol(protocol)
    }
}

fn normalize_string(protocol: &str, raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.is_empty() {
        return fallback_for_protocol(protocol).into();
    }

    if RUNNING_TOKENS.contains(&lower.as_str()) { return "running".into(); }
    if IDLE_TOKENS.contains(&lower.as_str()) { return "idle".into(); }
    if FAULT_TOKENS.contains(&lower.as_str()) { return "fault".into(); }
    if UNKNOWN_TOKENS.contains(&lower.as_str()) { return "unknown".into(); }

    // Protocol-specific aliases
    match protocol {
        "bacnet" => {
            if lower == "in alarm" || lower == "fault detected" || lower == "offnormal" {
                return "fault".into();
            }
        }
        "opcua" => {
            if lower.contains("bad") || lower.contains("uncertain") { return "fault".into(); }
            if lower.contains("good") { return "running".into(); }
        }
        "mqtt" => {
            if lower == "connected" { return "running".into(); }
            if lower == "disconnected" { return "idle".into(); }
        }
        _ => {}
    }

    fallback_for_protocol(protocol).into()
}

fn fallback_for_protocol(protocol: &str) -> &'static str {
    if protocol == "system" { "running" } else { "unknown" }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_running_tokens() {
        assert_eq!(normalize_device_state("opcua", "running"), "running");
        assert_eq!(normalize_device_state("opcua", "active"), "running");
        assert_eq!(normalize_device_state("opcua", "true"), "running");
        assert_eq!(normalize_device_state("opcua", "1"), "running");
    }

    #[test]
    fn test_idle_tokens() {
        assert_eq!(normalize_device_state("opcua", "idle"), "idle");
        assert_eq!(normalize_device_state("opcua", "stopped"), "idle");
        assert_eq!(normalize_device_state("opcua", "0"), "idle");
    }

    #[test]
    fn test_fault_tokens() {
        assert_eq!(normalize_device_state("opcua", "fault"), "fault");
        assert_eq!(normalize_device_state("opcua", "error"), "fault");
    }

    #[test]
    fn test_empty_uses_fallback() {
        assert_eq!(normalize_device_state("system", ""), "running");
        assert_eq!(normalize_device_state("opcua", ""), "unknown");
    }

    #[test]
    fn test_opcua_quality_strings() {
        assert_eq!(normalize_device_state("opcua", "BadNotConnected"), "fault");
        assert_eq!(normalize_device_state("opcua", "GoodLocalOverride"), "running");
    }

    #[test]
    fn test_bacnet_specific() {
        assert_eq!(normalize_device_state("bacnet", "in alarm"), "fault");
        assert_eq!(normalize_device_state("bacnet", "offnormal"), "fault");
    }

    #[test]
    fn test_numeric_states() {
        assert_eq!(normalize_device_state("modbus", "0"), "idle");
        assert_eq!(normalize_device_state("modbus", "1"), "running");
        assert_eq!(normalize_device_state("modbus", "2"), "fault");
    }
}
