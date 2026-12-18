/// Delimiter-based frame reassembly from streaming socket reads.
pub struct FrameReader {
    buf: Vec<u8>,
    delimiter: Vec<u8>,
    capacity: usize,
}

impl FrameReader {
    pub fn new(delimiter: &[u8], capacity: usize) -> Self {
        Self {
            buf: Vec::with_capacity(4096),
            delimiter: delimiter.to_vec(),
            capacity,
        }
    }

    pub fn append(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();

        if self.buf.is_empty() && data.is_empty() {
            return frames;
        }

        self.buf.extend_from_slice(data);

        if self.buf.len() > self.capacity {
            eprintln!(
                "[ipc-consumer] Buffer overflow ({} > {}), discarding",
                self.buf.len(),
                self.capacity
            );
            self.buf.clear();
            return frames;
        }

        let delim_len = self.delimiter.len();
        if delim_len == 0 {
            return frames;
        }

        let mut scan = 0;
        loop {
            let haystack = &self.buf[scan..];
            let pos = memchr_find(haystack, &self.delimiter);
            match pos {
                Some(idx) => {
                    let abs = scan + idx;
                    if abs > scan {
                        frames.push(self.buf[scan..abs].to_vec());
                    }
                    scan = abs + delim_len;
                }
                None => break,
            }
        }

        if scan > 0 {
            if scan >= self.buf.len() {
                self.buf.clear();
            } else {
                let tail = self.buf[scan..].to_vec();
                self.buf = tail;
            }
        }

        frames
    }

    pub fn reset(&mut self) {
        self.buf.clear();
    }
}

pub fn memchr_find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.len() == 1 {
        return memchr_single(haystack, needle[0]);
    }
    if needle.len() > haystack.len() {
        return None;
    }
    for i in 0..=(haystack.len() - needle.len()) {
        if &haystack[i..i + needle.len()] == needle {
            return Some(i);
        }
    }
    None
}

pub fn memchr_single(haystack: &[u8], byte: u8) -> Option<usize> {
    haystack.iter().position(|&b| b == byte)
}

const CONTROL_MARKER: &[u8] = b"\"__control\"";

pub fn is_control_frame(frame: &[u8]) -> bool {
    if frame.len() < 15 {
        return false;
    }
    memchr_find(frame, CONTROL_MARKER).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_frame_newline_delimited() {
        let mut reader = FrameReader::new(b"\n", 1024);
        let frames = reader.append(b"{\"metric\":\"temp\"}\n");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0], b"{\"metric\":\"temp\"}");
    }

    #[test]
    fn multiple_frames_in_one_read() {
        let mut reader = FrameReader::new(b"\n", 1024);
        let frames = reader.append(b"a\nb\nc\n");
        assert_eq!(frames.len(), 3);
        assert_eq!(frames[0], b"a");
        assert_eq!(frames[1], b"b");
        assert_eq!(frames[2], b"c");
    }

    #[test]
    fn partial_frame_across_reads() {
        let mut reader = FrameReader::new(b"\n", 1024);
        let f1 = reader.append(b"hel");
        assert_eq!(f1.len(), 0);
        let f2 = reader.append(b"lo\n");
        assert_eq!(f2.len(), 1);
        assert_eq!(f2[0], b"hello");
    }

    #[test]
    fn overflow_discard() {
        let mut reader = FrameReader::new(b"\n", 10);
        let frames = reader.append(b"this is way too long for the buffer");
        assert_eq!(frames.len(), 0);
        // After overflow, buffer is cleared — next append works fresh
        let frames = reader.append(b"ok\n");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0], b"ok");
    }

    #[test]
    fn empty_input() {
        let mut reader = FrameReader::new(b"\n", 1024);
        let frames = reader.append(b"");
        assert_eq!(frames.len(), 0);
    }

    #[test]
    fn multi_byte_delimiter() {
        let mut reader = FrameReader::new(b"\r\n", 1024);
        let frames = reader.append(b"first\r\nsecond\r\n");
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0], b"first");
        assert_eq!(frames[1], b"second");
    }

    #[test]
    fn empty_frames_between_delimiters_skipped() {
        let mut reader = FrameReader::new(b"\n", 1024);
        let frames = reader.append(b"\n\na\n\n");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0], b"a");
    }

    #[test]
    fn reset_clears_buffer() {
        let mut reader = FrameReader::new(b"\n", 1024);
        reader.append(b"partial");
        reader.reset();
        let frames = reader.append(b"fresh\n");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0], b"fresh");
    }

    #[test]
    fn control_frame_detection() {
        assert!(is_control_frame(b"{\"__control\":\"device-schema\",\"fields\":[]}"));
        assert!(!is_control_frame(b"{\"metric\":\"temp\",\"value\":42}"));
        assert!(!is_control_frame(b"short"));
    }
}
