// Same rules as the desktop's parser (src/core/range.ts), so both players seek the same way.

#[derive(Debug, PartialEq, Eq)]
pub enum Requested {
    /// No usable Range header: serve the whole file with 200.
    Whole,
    /// `end` is inclusive.
    Part { start: u64, end: u64 },
    /// Answer 416.
    Unsatisfiable,
}

/// A single-part HTTP Range header (RFC 9110 §14). Multi-part, reversed or malformed ranges are ignored rather than
/// refused, as browsers then fall back to reading the whole file.
pub fn parse_range(header: Option<&str>, size: u64) -> Requested {
    let Some((raw_start, raw_end)) = header
        .and_then(|h| h.trim().strip_prefix("bytes="))
        .and_then(|r| r.split_once('-'))
    else {
        return Requested::Whole;
    };
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !digits(raw_start) || !digits(raw_end) || (raw_start.is_empty() && raw_end.is_empty()) {
        return Requested::Whole;
    }

    if raw_start.is_empty() {
        let suffix: u64 = raw_end.parse().unwrap_or(u64::MAX);
        if suffix == 0 || size == 0 {
            return Requested::Unsatisfiable;
        }
        return Requested::Part {
            start: size.saturating_sub(suffix),
            end: size - 1,
        };
    }

    let start: u64 = raw_start.parse().unwrap_or(u64::MAX);
    if start >= size {
        return Requested::Unsatisfiable;
    }
    let end = if raw_end.is_empty() {
        size - 1
    } else {
        raw_end.parse().unwrap_or(u64::MAX).min(size - 1)
    };
    if end < start {
        Requested::Whole
    } else {
        Requested::Part { start, end }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_header_means_the_whole_file() {
        assert_eq!(parse_range(None, 100), Requested::Whole);
    }

    #[test]
    fn open_ended_range() {
        assert_eq!(
            parse_range(Some("bytes=10-"), 100),
            Requested::Part { start: 10, end: 99 }
        );
    }

    #[test]
    fn closed_range_is_clamped_to_the_file_size() {
        assert_eq!(
            parse_range(Some("bytes=0-0"), 100),
            Requested::Part { start: 0, end: 0 }
        );
        assert_eq!(
            parse_range(Some("bytes=90-500"), 100),
            Requested::Part { start: 90, end: 99 }
        );
    }

    #[test]
    fn suffix_range() {
        assert_eq!(
            parse_range(Some("bytes=-10"), 100),
            Requested::Part { start: 90, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=-500"), 100),
            Requested::Part { start: 0, end: 99 }
        );
    }

    #[test]
    fn unsatisfiable_ranges() {
        assert_eq!(
            parse_range(Some("bytes=100-"), 100),
            Requested::Unsatisfiable
        );
        assert_eq!(parse_range(Some("bytes=-0"), 100), Requested::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=0-"), 0), Requested::Unsatisfiable);
    }

    #[test]
    fn malformed_or_multi_part_ranges_are_ignored() {
        for header in [
            "bytes=5-2",
            "bytes=0-1,5-6",
            "items=0-1",
            "bytes=-",
            "bytes=abc-",
        ] {
            assert_eq!(parse_range(Some(header), 100), Requested::Whole, "{header}");
        }
    }
}
