// Reads and rewrites HLS playlists for the stream server (http_source.rs), by the same rules as the desktop's
// src/core/hls.ts: a VOD media playlist that can be served piece by piece, nothing else.
use reqwest::Url;
use std::collections::HashMap;

/// The type a stream plugin gives a track whose `url` is an HLS playlist.
pub const HLS_MIME: &str = "application/vnd.apple.mpegurl";

pub const MAX_PLAYLIST_BYTES: usize = 1_048_576;
const MAX_PIECES: usize = 5000;
const PLAYLIST_TYPES: [&str; 4] = [
    HLS_MIME,
    "application/x-mpegurl",
    "audio/mpegurl",
    "audio/x-mpegurl",
];
/// The media playlist tags the player gets as they are (none carries an address); EXT-X-MAP and EXT-X-KEY are rebuilt.
const KEPT_TAGS: [&str; 11] = [
    "#EXTM3U",
    "#EXT-X-VERSION",
    "#EXT-X-TARGETDURATION",
    "#EXT-X-MEDIA-SEQUENCE",
    "#EXT-X-DISCONTINUITY",
    "#EXT-X-DISCONTINUITY-SEQUENCE",
    "#EXT-X-PLAYLIST-TYPE",
    "#EXT-X-INDEPENDENT-SEGMENTS",
    "#EXT-X-PROGRAM-DATE-TIME",
    "#EXTINF",
    "#EXT-X-ENDLIST",
];

pub struct Playlist {
    /// The playlist text, split on `\n`.
    pub lines: Vec<String>,
    /// Absolute upstream URL of each piece: the EXT-X-MAP first if there is one, then the segments in order.
    pub pieces: Vec<Url>,
}

/// Whether a Content-Type names an HLS playlist.
pub fn is_hls_type(ct: &str) -> bool {
    let bare = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    PLAYLIST_TYPES.contains(&bare.as_str())
}

/// Trims as the desktop's `String.trim` does: white space and a byte order mark.
fn trim(line: &str) -> &str {
    line.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// A tag line's name (`#EXTINF`) and what follows its first `:`.
fn tag_of(line: &str) -> (&str, &str) {
    line.split_once(':').unwrap_or((line, ""))
}

/// An attribute list by name, split on the commas outside quoted strings; a repeated name keeps its last value.
fn attributes(list: &str) -> HashMap<&str, &str> {
    let mut items = Vec::new();
    let mut quoted = false;
    let mut start = 0;
    for (i, c) in list.char_indices() {
        if c == '"' {
            quoted = !quoted;
        } else if c == ',' && !quoted {
            items.push(&list[start..i]);
            start = i + 1;
        }
    }
    items.push(&list[start..]);
    items
        .into_iter()
        .filter_map(|item| item.split_once('='))
        .map(|(name, value)| (trim(name), trim(value)))
        .collect()
}

/// The text of a quoted-string attribute value; `None` when there is none.
fn unquote(value: Option<&str>) -> Option<&str> {
    value
        .filter(|v| v.len() >= 2 && v.starts_with('"') && v.ends_with('"'))
        .map(|v| &v[1..v.len() - 1])
}

fn resolve(reference: &str, base: &Url) -> Result<Url, String> {
    base.join(reference)
        .map_err(|_| "That stream playlist has an address we cannot use.".to_string())
}

/// Reads a VOD media playlist. Anything that can't be served piece by piece (live, variants, encryption, byte ranges,
/// too big) is an error with a message for the user. Relative addresses are resolved against `base`, the playlist's
/// own final URL after redirects.
pub fn parse(text: &str, base: &Url) -> Result<Playlist, String> {
    if text.len() > MAX_PLAYLIST_BYTES {
        return Err("That stream playlist is too big.".into());
    }
    let lines: Vec<String> = text.split('\n').map(str::to_owned).collect();
    if trim(&lines[0]) != "#EXTM3U" {
        return Err("That stream isn't a playlist.".into());
    }
    let mut vod = false;
    let mut pieces = Vec::new();
    for raw in &lines {
        let line = trim(raw);
        if line.is_empty() {
            continue;
        }
        let (tag, list) = tag_of(line);
        if !line.starts_with('#') {
            pieces.push(resolve(line, base)?);
        } else if line == "#EXT-X-PLAYLIST-TYPE:VOD" || line == "#EXT-X-ENDLIST" {
            vod = true;
        } else if line.starts_with("#EXT-X-STREAM-INF") {
            return Err("That stream offers several qualities, which we cannot play yet.".into());
        } else if tag == "#EXT-X-KEY" {
            let key = attributes(list);
            if key.get("METHOD") != Some(&"NONE") || key.contains_key("URI") {
                return Err("That stream is encrypted.".into());
            }
        } else if line.starts_with("#EXT-X-BYTERANGE") {
            return Err("That stream uses byte ranges, which we cannot play.".into());
        } else if tag == "#EXT-X-MAP" {
            let map = attributes(list);
            match unquote(map.get("URI").copied()) {
                Some(uri) if !map.contains_key("BYTERANGE") => pieces.push(resolve(uri, base)?),
                _ => return Err("That stream uses byte ranges, which we cannot play.".into()),
            }
        }
        if pieces.len() > MAX_PIECES {
            return Err("That stream is too long.".into());
        }
    }
    if !vod {
        return Err("That stream is live, which we cannot play.".into());
    }
    Ok(Playlist { lines, pieces })
}

/// The playlist as the player gets it: each piece's address replaced by `piece_url(n)`, the allow-listed tags kept,
/// EXT-X-MAP and EXT-X-KEY rebuilt with nothing of the upstream's, and every other tag dropped, so the only addresses
/// left are ours.
pub fn rewrite(p: &Playlist, piece_url: impl Fn(usize) -> String) -> String {
    let mut n = 0;
    let mut out = Vec::with_capacity(p.lines.len());
    for raw in &p.lines {
        let line = trim(raw);
        let (tag, _) = tag_of(line);
        if line.is_empty() {
            out.push(String::new());
        } else if !line.starts_with('#') {
            out.push(piece_url(n));
            n += 1;
        } else if tag == "#EXT-X-MAP" {
            out.push(format!("#EXT-X-MAP:URI=\"{}\"", piece_url(n)));
            n += 1;
        } else if tag == "#EXT-X-KEY" {
            out.push("#EXT-X-KEY:METHOD=NONE".into());
        } else if KEPT_TAGS.contains(&tag) {
            out.push(line.to_owned());
        }
    }
    out.join("\n")
}

/// The type a piece is served as, fixed by its extension rather than whatever the upstream says.
pub fn piece_mime(url: &Url) -> &'static str {
    let name = url.path().rsplit('/').next().unwrap_or("");
    match name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
    {
        Some(ext) if ext == "aac" => "audio/aac",
        Some(ext) if ext == "ts" => "video/mp2t",
        _ => "audio/mp4",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL0: &str = "https://cdn.example/a/playlist.m3u8";
    const SOUNDCLOUD: &str = "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:0\n\
#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI=\"https://cdn.example/a/init.mp4?x=1\"\n#EXTINF:10.0,\n\
https://cdn.example/a/data000.m4s?x=1\n#EXTINF:10.0,\nhttps://cdn.example/a/data001.m4s?x=1\n#EXT-X-ENDLIST";

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    fn parsed(text: &str) -> Result<Playlist, String> {
        parse(text, &url(URL0))
    }

    fn with_line(line: &str) -> String {
        SOUNDCLOUD.replace("#EXT-X-ENDLIST", &format!("{line}\n#EXT-X-ENDLIST"))
    }

    #[test]
    fn parses_vod_with_map() {
        let p = parsed(SOUNDCLOUD).unwrap();
        let pieces: Vec<&str> = p.pieces.iter().map(Url::as_str).collect();
        assert_eq!(
            pieces,
            [
                "https://cdn.example/a/init.mp4?x=1",
                "https://cdn.example/a/data000.m4s?x=1",
                "https://cdn.example/a/data001.m4s?x=1",
            ]
        );
        assert_eq!(p.lines.join("\n"), SOUNDCLOUD);
    }

    #[test]
    fn accepts_endlist_or_vod_type_alone() {
        let endlist = parsed("#EXTM3U\n#EXTINF:1,\ns.ts\n#EXT-X-ENDLIST").unwrap();
        assert_eq!(endlist.pieces.len(), 1);
        let typed = parsed("#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\ns.ts").unwrap();
        assert_eq!(typed.pieces.len(), 1);
    }

    #[test]
    fn copes_with_crlf() {
        let p = parsed(&SOUNDCLOUD.replace('\n', "\r\n")).unwrap();
        assert_eq!(
            p.pieces[1].as_str(),
            "https://cdn.example/a/data000.m4s?x=1"
        );
        let lf = rewrite(&parsed(SOUNDCLOUD).unwrap(), |n| format!("/x/{n}"));
        assert_eq!(rewrite(&p, |n| format!("/x/{n}")), lf);
    }

    #[test]
    fn resolves_relative_against_final_url() {
        let text = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI=\"../init.mp4\"\n#EXTINF:5,\nseg0.ts\n#EXT-X-ENDLIST";
        let p = parse(text, &url("https://cdn.example/a/b/playlist.m3u8")).unwrap();
        let pieces: Vec<&str> = p.pieces.iter().map(Url::as_str).collect();
        assert_eq!(
            pieces,
            [
                "https://cdn.example/a/init.mp4",
                "https://cdn.example/a/b/seg0.ts"
            ]
        );
    }

    #[test]
    fn refuses_no_header() {
        assert!(parsed(&SOUNDCLOUD.replace("#EXTM3U\n", "")).is_err());
    }

    #[test]
    fn refuses_master() {
        assert!(parsed(&with_line("#EXT-X-STREAM-INF:BANDWIDTH=1000")).is_err());
    }

    #[test]
    fn refuses_key() {
        assert!(
            parsed(&with_line(
                "#EXT-X-KEY:METHOD=AES-128,URI=\"https://cdn.example/k\""
            ))
            .is_err()
        );
        assert!(
            parsed(&with_line(
                "#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"https://cdn.example/k\""
            ))
            .is_err()
        );
        // A key line with no METHOD at all is not NONE either.
        assert!(parsed(&with_line("#EXT-X-KEY:URI=\"https://cdn.example/k\"")).is_err());
    }

    #[test]
    fn allows_key_none() {
        assert_eq!(
            parsed(&with_line("#EXT-X-KEY:METHOD=NONE"))
                .unwrap()
                .pieces
                .len(),
            3
        );
    }

    #[test]
    fn refuses_byterange() {
        assert!(parsed(&with_line("#EXT-X-BYTERANGE:100@0")).is_err());
    }

    #[test]
    fn refuses_a_ranged_or_uri_less_map() {
        let ranged = SOUNDCLOUD.replace("init.mp4?x=1\"", "init.mp4?x=1\",BYTERANGE=\"10@0\"");
        assert!(parsed(&ranged).is_err());
        let bare = SOUNDCLOUD.replace("URI=\"https://cdn.example/a/init.mp4?x=1\"", "FOO=1");
        assert!(parsed(&bare).is_err());
    }

    #[test]
    fn refuses_live() {
        let live = SOUNDCLOUD
            .replace("#EXT-X-PLAYLIST-TYPE:VOD\n", "")
            .replace("#EXT-X-ENDLIST", "");
        assert!(parsed(&live).is_err());
    }

    #[test]
    fn refuses_oversize() {
        let big = format!("{SOUNDCLOUD}\n#{}", "x".repeat(MAX_PLAYLIST_BYTES));
        assert!(parsed(&big).is_err());
        // Counted in bytes, not characters.
        let wide = format!("#EXTM3U\n#EXT-X-ENDLIST\n#{}", "\u{e9}".repeat(524_288));
        assert!(wide.chars().count() < MAX_PLAYLIST_BYTES);
        assert!(parsed(&wide).is_err());
    }

    #[test]
    fn refuses_too_many_pieces() {
        let pieces = |n: usize| format!("#EXTM3U\n#EXT-X-ENDLIST\n{}", "s.ts\n".repeat(n));
        assert_eq!(parsed(&pieces(5000)).unwrap().pieces.len(), 5000);
        assert!(parsed(&pieces(5001)).is_err());
    }

    #[test]
    fn rewrites_pieces_and_keeps_the_allow_listed_tags() {
        let p = parsed(SOUNDCLOUD).unwrap();
        let out = rewrite(&p, |n| format!("/x/{n}"));
        assert_eq!(
            out,
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n\
#EXT-X-MAP:URI=\"/x/0\"\n#EXTINF:10.0,\n/x/1\n#EXTINF:10.0,\n/x/2\n#EXT-X-ENDLIST"
        );
    }

    #[test]
    fn drops_tags_off_the_allow_list_whatever_address_they_carry() {
        let plain = rewrite(&parsed(SOUNDCLOUD).unwrap(), |n| format!("/x/{n}"));
        for line in [
            "#EXT-X-PART:DURATION=1,URI=\"http://192.168.1.1/part\"",
            "#EXT-X-PRELOAD-HINT:TYPE=PART,URI=\"http://192.168.1.1/hint\"",
            "#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI=\"http://192.168.1.1/iframes\"",
            "#EXT-X-DATERANGE:ID=\"a\",START-DATE=\"2026-01-01T00:00:00Z\",X-ASSET-URI=\"http://192.168.1.1/asset\"",
            "# a comment http://192.168.1.1/comment",
        ] {
            let p = parsed(&with_line(line)).unwrap();
            assert_eq!(p.pieces.len(), 3, "{line}");
            assert_eq!(rewrite(&p, |n| format!("/x/{n}")), plain, "{line}");
        }
    }

    #[test]
    fn the_map_piece_is_its_uri_attribute_not_one_whose_name_ends_in_uri() {
        let text = SOUNDCLOUD.replace(
            "#EXT-X-MAP:URI=\"https://cdn.example/a/init.mp4?x=1\"",
            "#EXT-X-MAP:X-A-URI=\"https://cdn/init.mp4\",URI=\"http://127.0.0.1:8080/x\"",
        );
        let p = parsed(&text).unwrap();
        assert_eq!(p.pieces[0].as_str(), "http://127.0.0.1:8080/x");
        let out = rewrite(&p, |n| format!("/x/{n}"));
        assert!(
            out.split('\n').any(|l| l == "#EXT-X-MAP:URI=\"/x/0\""),
            "{out}"
        );
        assert!(
            !out.contains("cdn/init.mp4") && !out.contains("127.0.0.1:8080"),
            "{out}"
        );
    }

    #[test]
    fn key_passes_only_as_method_none_with_no_uri_read_from_its_own_attributes() {
        for line in [
            "#EXT-X-KEY:KEYFORMAT=\"METHOD=NONE,\",METHOD=AES-128,URI=\"https://cdn.example/k\"",
            "#EXT-X-KEY:METHOD=NONE,URI=\"http://192.168.1.1/k\"",
            "#EXT-X-KEY:X-METHOD=NONE",
            "#EXT-X-KEY",
        ] {
            assert!(parsed(&with_line(line)).is_err(), "{line}");
        }
        let out = rewrite(
            &parsed(&with_line("#EXT-X-KEY:METHOD=NONE")).unwrap(),
            |n| format!("/x/{n}"),
        );
        assert!(
            out.split('\n').any(|l| l == "#EXT-X-KEY:METHOD=NONE"),
            "{out}"
        );
    }

    #[test]
    fn a_real_soundcloud_playlist_keeps_every_piece_and_its_map() {
        let text = include_str!("../../../src/core/fixtures/soundcloud.m3u8");
        let p = parse(
            text,
            &url("https://playback.media-streaming.soundcloud.cloud/x/aac_96k/y/playlist.m3u8"),
        )
        .unwrap();
        let segments: Vec<&str> = text
            .split('\n')
            .filter(|l| l.starts_with("https://"))
            .collect();
        assert_eq!(segments.len(), 25);
        let pieces: Vec<&str> = p.pieces.iter().map(Url::as_str).collect();
        assert_eq!(pieces[1..], segments[..]);
        assert!(pieces[0].contains("/init.mp4?"), "{}", pieces[0]);
        let out = rewrite(&p, |n| format!("/x/{n}"));
        let tags: Vec<&str> = out
            .split('\n')
            .filter(|l| !l.starts_with("#EXTINF:"))
            .collect();
        let mut expected = vec![
            "#EXTM3U".to_string(),
            "#EXT-X-VERSION:7".into(),
            "#EXT-X-TARGETDURATION:10".into(),
            "#EXT-X-MEDIA-SEQUENCE:0".into(),
            "#EXT-X-PLAYLIST-TYPE:VOD".into(),
            "#EXT-X-MAP:URI=\"/x/0\"".into(),
        ];
        expected.extend((1..=25).map(|n| format!("/x/{n}")));
        expected.push("#EXT-X-ENDLIST".into());
        assert_eq!(tags, expected);
        assert_eq!(
            out.split('\n')
                .filter(|l| l.starts_with("#EXTINF:"))
                .count(),
            25
        );
    }

    #[test]
    fn piece_mime_by_extension() {
        assert_eq!(
            piece_mime(&url("https://cdn.example/a.aac?q=1")),
            "audio/aac"
        );
        assert_eq!(piece_mime(&url("https://cdn.example/a.TS")), "video/mp2t");
        assert_eq!(
            piece_mime(&url("https://cdn.example/a/data000.m4s?x=1")),
            "audio/mp4"
        );
        assert_eq!(
            piece_mime(&url("https://cdn.example/a/init.mp4")),
            "audio/mp4"
        );
        assert_eq!(piece_mime(&url("https://cdn.example/a/noext")), "audio/mp4");
    }

    #[test]
    fn hls_types_ignore_case_and_parameters() {
        for ct in [
            "application/vnd.apple.mpegurl",
            "Application/X-MPEGURL",
            "audio/mpegurl; charset=utf-8",
            "AUDIO/x-mpegurl",
        ] {
            assert!(is_hls_type(ct), "{ct}");
        }
        assert!(!is_hls_type("audio/mpeg"));
        assert!(!is_hls_type(""));
    }
}
