use std::io::Write;

struct BufReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> BufReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    fn read_u8(&mut self) -> Option<u8> {
        if self.remaining() < 1 {
            return None;
        }
        let v = self.data[self.pos];
        self.pos += 1;
        Some(v)
    }

    fn read_u16(&mut self) -> Option<u16> {
        if self.remaining() < 2 {
            return None;
        }
        let v = u16::from_le_bytes([self.data[self.pos], self.data[self.pos + 1]]);
        self.pos += 2;
        Some(v)
    }

    fn read_u32(&mut self) -> Option<u32> {
        if self.remaining() < 4 {
            return None;
        }
        let v = u32::from_le_bytes([
            self.data[self.pos],
            self.data[self.pos + 1],
            self.data[self.pos + 2],
            self.data[self.pos + 3],
        ]);
        self.pos += 4;
        Some(v)
    }

    fn read_f64(&mut self) -> Option<f64> {
        if self.remaining() < 8 {
            return None;
        }
        let v = f64::from_le_bytes([
            self.data[self.pos],
            self.data[self.pos + 1],
            self.data[self.pos + 2],
            self.data[self.pos + 3],
            self.data[self.pos + 4],
            self.data[self.pos + 5],
            self.data[self.pos + 6],
            self.data[self.pos + 7],
        ]);
        self.pos += 8;
        Some(v)
    }

    fn read_str(&mut self) -> Option<&'a [u8]> {
        let len = self.read_u16()? as usize;
        if self.remaining() < len {
            return None;
        }
        let s = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Some(s)
    }
}

const HEX: [u8; 16] = *b"0123456789abcdef";

fn write_json_escaped(out: &mut Vec<u8>, s: &[u8]) {
    for &b in s {
        match b {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\t' => out.extend_from_slice(b"\\t"),
            b if b < 0x20 => {
                out.extend_from_slice(b"\\u00");
                out.push(HEX[(b >> 4) as usize]);
                out.push(HEX[(b & 0x0f) as usize]);
            }
            _ => out.push(b),
        }
    }
}

fn write_json_number(out: &mut Vec<u8>, v: f64) {
    if v.is_nan() || v.is_infinite() {
        out.extend_from_slice(b"null");
    } else {
        write!(out, "{}", v).unwrap();
    }
}

fn write_json_key_str(out: &mut Vec<u8>, key: &[u8], val: &[u8]) {
    out.extend_from_slice(b",\"");
    out.extend_from_slice(key);
    out.extend_from_slice(b"\":\"");
    write_json_escaped(out, val);
    out.push(b'"');
}

fn write_opt_field(
    reader: &mut BufReader,
    out: &mut Vec<u8>,
    mask: u32,
    bit: u32,
    name: &[u8],
) -> Option<()> {
    if mask & (1 << bit) != 0 {
        let val = reader.read_str()?;
        write_json_key_str(out, name, val);
    }
    Some(())
}

const OPT_NAMES_A: [&[u8]; 6] = [
    b"deviceId",
    b"endpoint_uuid",
    b"device_uuid",
    b"protocol",
    b"resolvedDisplayName",
    b"deviceDisplayName",
];

const OPT_NAMES_B: [&[u8]; 7] = [
    b"qualityCode",
    b"rawObjectName",
    b"rawPointName",
    b"normalizationName",
    b"normalizationDeviceName",
    b"sourceEndpointName",
    b"pointUuid",
];

fn write_reading_json(reader: &mut BufReader, out: &mut Vec<u8>) -> Option<()> {
    let mask = reader.read_u32()?;

    out.push(b'{');

    let ts = reader.read_str()?;
    out.extend_from_slice(b"\"timestamp\":\"");
    write_json_escaped(out, ts);
    out.push(b'"');

    let dn = reader.read_str()?;
    write_json_key_str(out, b"deviceName", dn);

    for (i, name) in OPT_NAMES_A.iter().enumerate() {
        write_opt_field(reader, out, mask, i as u32, name)?;
    }

    let metric = reader.read_str()?;
    write_json_key_str(out, b"metric", metric);

    out.extend_from_slice(b",\"value\":");
    let vtype = reader.read_u8()?;
    match vtype {
        0 => out.extend_from_slice(b"null"),
        1 => {
            let v = reader.read_f64()?;
            write_json_number(out, v);
        }
        2 => out.extend_from_slice(b"true"),
        3 => out.extend_from_slice(b"false"),
        4 => {
            let s = reader.read_str()?;
            out.push(b'"');
            write_json_escaped(out, s);
            out.push(b'"');
        }
        _ => out.extend_from_slice(b"null"),
    }

    if mask & (1 << 14) != 0 {
        let unit = reader.read_str()?;
        write_json_key_str(out, b"unit", unit);
    }

    let q = reader.read_u8()?;
    out.extend_from_slice(b",\"quality\":\"");
    out.extend_from_slice(match q {
        0 => b"GOOD" as &[u8],
        1 => b"BAD",
        _ => b"UNCERTAIN",
    });
    out.push(b'"');

    for (i, name) in OPT_NAMES_B.iter().enumerate() {
        write_opt_field(reader, out, mask, (i + 6) as u32, name)?;
    }

    if mask & (1 << 13) != 0 {
        out.extend_from_slice(b",\"writable\":true");
    }

    out.push(b'}');
    Some(())
}

pub fn decode_batch_to_json(buf: &[u8]) -> Option<Vec<u8>> {
    let mut reader = BufReader::new(buf);

    let version = reader.read_u8()?;
    if version != 1 {
        eprintln!("[ipc] Unknown batch format version: {version}");
        return None;
    }

    let count = reader.read_u32()?;
    if count as usize > reader.remaining() {
        eprintln!(
            "[ipc] Batch count ({count}) exceeds remaining buffer ({} bytes), rejecting",
            reader.remaining()
        );
        return None;
    }
    let batch_ts = reader.read_str()?;

    let mut out = Vec::with_capacity(count as usize * 400 + 128);

    if count == 1 {
        write_reading_json(&mut reader, &mut out)?;
    } else {
        out.extend_from_slice(b"{\"timestamp\":\"");
        write_json_escaped(&mut out, batch_ts);
        out.extend_from_slice(b"\",\"readings\":[");
        for i in 0..count {
            if i > 0 {
                out.push(b',');
            }
            write_reading_json(&mut reader, &mut out)?;
        }
        out.extend_from_slice(b"]}");
    }

    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_str(buf: &mut Vec<u8>, s: &str) {
        buf.extend_from_slice(&(s.len() as u16).to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
    }

    fn build_minimal_reading(mask: u32) -> Vec<u8> {
        let mut r = Vec::new();
        r.extend_from_slice(&mask.to_le_bytes());
        write_str(&mut r, "2024-01-01T00:00:00Z");
        write_str(&mut r, "Device1");
        write_str(&mut r, "temperature");
        r.push(1); // f64
        r.extend_from_slice(&72.5_f64.to_le_bytes());
        r.push(0); // quality GOOD
        r
    }

    fn build_single_batch(reading_bytes: &[u8], batch_ts: &str) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.push(1); // version
        buf.extend_from_slice(&1_u32.to_le_bytes()); // count=1
        write_str(&mut buf, batch_ts);
        buf.extend_from_slice(reading_bytes);
        buf
    }

    fn build_multi_batch(readings: &[Vec<u8>], batch_ts: &str) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.push(1);
        buf.extend_from_slice(&(readings.len() as u32).to_le_bytes());
        write_str(&mut buf, batch_ts);
        for r in readings {
            buf.extend_from_slice(r);
        }
        buf
    }

    fn parse_json(bytes: &[u8]) -> serde_json::Value {
        serde_json::from_slice(bytes).expect("valid JSON")
    }

    #[test]
    fn single_reading_f64() {
        let reading = build_minimal_reading(0);
        let batch = build_single_batch(&reading, "2024-01-01T00:00:00Z");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["timestamp"], "2024-01-01T00:00:00Z");
        assert_eq!(v["deviceName"], "Device1");
        assert_eq!(v["metric"], "temperature");
        assert_eq!(v["value"], 72.5);
        assert_eq!(v["quality"], "GOOD");
        assert!(v.get("readings").is_none());
    }

    #[test]
    fn multi_reading_envelope() {
        let r1 = build_minimal_reading(0);
        let r2 = build_minimal_reading(0);
        let batch = build_multi_batch(&[r1, r2], "2024-01-01T00:00:00Z");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["timestamp"], "2024-01-01T00:00:00Z");
        let readings = v["readings"].as_array().unwrap();
        assert_eq!(readings.len(), 2);
        assert_eq!(readings[0]["deviceName"], "Device1");
        assert_eq!(readings[1]["metric"], "temperature");
    }

    #[test]
    fn value_type_null() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "2024-01-01T00:00:00Z");
        write_str(&mut r, "Dev");
        write_str(&mut r, "metric");
        r.push(0); // null
        r.push(0); // GOOD
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert!(v["value"].is_null());
    }

    #[test]
    fn value_type_true() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(2); // true
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["value"], true);
    }

    #[test]
    fn value_type_false() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(3); // false
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["value"], false);
    }

    #[test]
    fn value_type_string() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(4); // string
        write_str(&mut r, "hello world");
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["value"], "hello world");
    }

    #[test]
    fn value_type_string_with_escapes() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(4);
        write_str(&mut r, "line1\nline2\t\"quoted\"\\back");
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["value"], "line1\nline2\t\"quoted\"\\back");
    }

    #[test]
    fn quality_bad() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(0);
        r.push(1); // BAD
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["quality"], "BAD");
    }

    #[test]
    fn quality_uncertain() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(0);
        r.push(2); // UNCERTAIN
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["quality"], "UNCERTAIN");
    }

    #[test]
    fn opt_fields_a_all_present() {
        let mask: u32 = 0b111111; // bits 0-5
        let mut r = Vec::new();
        r.extend_from_slice(&mask.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "dev-id-1");
        write_str(&mut r, "ep-uuid-1");
        write_str(&mut r, "dev-uuid-1");
        write_str(&mut r, "opcua");
        write_str(&mut r, "Resolved Name");
        write_str(&mut r, "Device Display");
        write_str(&mut r, "metric");
        r.push(0); // null value
        r.push(0); // GOOD
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["deviceId"], "dev-id-1");
        assert_eq!(v["endpoint_uuid"], "ep-uuid-1");
        assert_eq!(v["device_uuid"], "dev-uuid-1");
        assert_eq!(v["protocol"], "opcua");
        assert_eq!(v["resolvedDisplayName"], "Resolved Name");
        assert_eq!(v["deviceDisplayName"], "Device Display");
    }

    #[test]
    fn opt_fields_b_all_present() {
        let mask: u32 = (0b1111111 << 6) | 0; // bits 6-12
        let mut r = Vec::new();
        r.extend_from_slice(&mask.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "metric");
        r.push(0); // null
        r.push(0); // GOOD
        write_str(&mut r, "qcode");
        write_str(&mut r, "rawObj");
        write_str(&mut r, "rawPoint");
        write_str(&mut r, "normName");
        write_str(&mut r, "normDev");
        write_str(&mut r, "srcEp");
        write_str(&mut r, "pt-uuid");
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["qualityCode"], "qcode");
        assert_eq!(v["rawObjectName"], "rawObj");
        assert_eq!(v["rawPointName"], "rawPoint");
        assert_eq!(v["normalizationName"], "normName");
        assert_eq!(v["normalizationDeviceName"], "normDev");
        assert_eq!(v["sourceEndpointName"], "srcEp");
        assert_eq!(v["pointUuid"], "pt-uuid");
    }

    #[test]
    fn writable_flag_bit13() {
        let mask: u32 = 1 << 13;
        let mut r = Vec::new();
        r.extend_from_slice(&mask.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(0);
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["writable"], true);
    }

    #[test]
    fn writable_flag_absent() {
        let reading = build_minimal_reading(0);
        let batch = build_single_batch(&reading, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert!(v.get("writable").is_none());
    }

    #[test]
    fn unit_field_bit14() {
        let mask: u32 = 1 << 14;
        let mut r = Vec::new();
        r.extend_from_slice(&mask.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(1);
        r.extend_from_slice(&22.5_f64.to_le_bytes());
        write_str(&mut r, "degC");
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["unit"], "degC");
    }

    #[test]
    fn all_bits_set() {
        let mask: u32 = 0x7FFF; // bits 0-14
        let mut r = Vec::new();
        r.extend_from_slice(&mask.to_le_bytes());
        write_str(&mut r, "2024-06-15T12:00:00Z");
        write_str(&mut r, "Dev1");
        // OPT_NAMES_A: bits 0-5
        write_str(&mut r, "did");
        write_str(&mut r, "ep-uuid");
        write_str(&mut r, "dev-uuid");
        write_str(&mut r, "opcua");
        write_str(&mut r, "resolved");
        write_str(&mut r, "devDisplay");
        write_str(&mut r, "temp");
        r.push(1);
        r.extend_from_slice(&42.0_f64.to_le_bytes());
        // bit 14: unit
        write_str(&mut r, "F");
        r.push(0); // GOOD
        // OPT_NAMES_B: bits 6-12
        write_str(&mut r, "qc");
        write_str(&mut r, "rawObj");
        write_str(&mut r, "rawPt");
        write_str(&mut r, "normN");
        write_str(&mut r, "normD");
        write_str(&mut r, "srcEp");
        write_str(&mut r, "ptUuid");
        // bit 13: writable (no data)
        let batch = build_single_batch(&r, "batch-ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["timestamp"], "2024-06-15T12:00:00Z");
        assert_eq!(v["deviceName"], "Dev1");
        assert_eq!(v["deviceId"], "did");
        assert_eq!(v["protocol"], "opcua");
        assert_eq!(v["value"], 42.0);
        assert_eq!(v["unit"], "F");
        assert_eq!(v["quality"], "GOOD");
        assert_eq!(v["qualityCode"], "qc");
        assert_eq!(v["pointUuid"], "ptUuid");
        assert_eq!(v["writable"], true);
    }

    #[test]
    fn reject_unknown_version() {
        let mut buf = vec![2]; // version 2
        buf.extend_from_slice(&1_u32.to_le_bytes());
        write_str(&mut buf, "ts");
        assert!(decode_batch_to_json(&buf).is_none());
    }

    #[test]
    fn reject_truncated_buffer() {
        let buf = vec![1, 0xFF, 0xFF, 0x00, 0x00]; // count=65535 but no data
        assert!(decode_batch_to_json(&buf).is_none());
    }

    #[test]
    fn reject_empty_buffer() {
        assert!(decode_batch_to_json(&[]).is_none());
    }

    #[test]
    fn nan_and_infinity_serialize_as_null() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(1);
        r.extend_from_slice(&f64::NAN.to_le_bytes());
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert!(v["value"].is_null());

        let mut r2 = Vec::new();
        r2.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r2, "ts");
        write_str(&mut r2, "Dev");
        write_str(&mut r2, "m");
        r2.push(1);
        r2.extend_from_slice(&f64::INFINITY.to_le_bytes());
        r2.push(0);
        let batch2 = build_single_batch(&r2, "ts");
        let out2 = decode_batch_to_json(&batch2).unwrap();
        let v2 = parse_json(&out2);
        assert!(v2["value"].is_null());
    }

    #[test]
    fn unknown_value_type_becomes_null() {
        let mut r = Vec::new();
        r.extend_from_slice(&0_u32.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        write_str(&mut r, "m");
        r.push(99); // unknown
        r.push(0);
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert!(v["value"].is_null());
    }

    #[test]
    fn selective_opt_fields() {
        let mask: u32 = (1 << 2) | (1 << 4) | (1 << 9); // device_uuid, resolvedDisplayName, normalizationName
        let mut r = Vec::new();
        r.extend_from_slice(&mask.to_le_bytes());
        write_str(&mut r, "ts");
        write_str(&mut r, "Dev");
        // bit 2: device_uuid
        write_str(&mut r, "uuid-123");
        // bit 4: resolvedDisplayName
        write_str(&mut r, "Pretty Name");
        write_str(&mut r, "metric");
        r.push(0); // null
        r.push(0); // GOOD
        // bit 9: normalizationName
        write_str(&mut r, "norm-rule");
        let batch = build_single_batch(&r, "ts");
        let out = decode_batch_to_json(&batch).unwrap();
        let v = parse_json(&out);
        assert_eq!(v["device_uuid"], "uuid-123");
        assert_eq!(v["resolvedDisplayName"], "Pretty Name");
        assert_eq!(v["normalizationName"], "norm-rule");
        assert!(v.get("deviceId").is_none());
        assert!(v.get("endpoint_uuid").is_none());
        assert!(v.get("protocol").is_none());
    }
}
