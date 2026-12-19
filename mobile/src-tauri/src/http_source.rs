// Plays the tracks of http albums (plain https audio files a plugin found) on the phone: the native player asks the
// loopback stream server (stream.rs) for `/http/<token>/<album>/<track>` and this proxies the request to the
// upstream with the player's Range, as the desktop does (src/main/http-source.ts). The URLs and headers come from
// plugins, so nothing here trusts them: https only, no odd port or user info, public addresses only on every hop,
// at most 5 redirects, no sign-in details sent to another origin, audio and image types only.
//
// Unlike the desktop there is no probing or caching: the player's Range goes through and the upstream's 200 or 206
// comes back as it is. ExoPlayer skips the bytes itself when a server ignores Range.
use std::{
    collections::VecDeque,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    body::Body,
    http::{HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use reqwest::{Url, redirect};
use serde::Deserialize;

const MAX_ALBUMS: usize = 50;
/// 500 tracks and a cover.
const MAX_FILES: usize = 501;
const MAX_REDIRECTS: usize = 5;
const MAX_HEADER_VALUE: usize = 2000;
/// Waiting for the server to start answering; the body itself can take as long as the song plays.
const HEADERS_TIMEOUT: Duration = Duration::from_secs(20);
/// The only request headers a plugin may attach to its tracks.
const TRACK_HEADERS: [&str; 6] = [
    "user-agent",
    "referer",
    "origin",
    "accept-language",
    "cookie",
    "authorization",
];

/// What the upstream may be: the real thing, or (tests only) a local server.
#[derive(Clone, Copy)]
pub enum Policy {
    Public,
    /// Tests only: allow plain http and private addresses, and skip the DNS check.
    #[cfg(test)]
    AllowLocal,
}

impl Policy {
    fn public_only(self) -> bool {
        match self {
            Policy::Public => true,
            #[cfg(test)]
            Policy::AllowLocal => false,
        }
    }
}

/// One audio file (or the cover) of an album, as the page registers it.
#[derive(Clone, Deserialize)]
pub struct HttpFile {
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    /// What to call the file when the upstream doesn't say (or says something that isn't audio or an image).
    pub mime: String,
}

/// The albums the page opened, newest last, at most [`MAX_ALBUMS`].
pub struct HttpAlbums {
    policy: Policy,
    albums: Mutex<VecDeque<(String, Arc<Vec<HttpFile>>)>>,
}

impl HttpAlbums {
    pub fn new(policy: Policy) -> Self {
        HttpAlbums {
            policy,
            albums: Mutex::new(VecDeque::new()),
        }
    }

    /// Registers an album under `id` (its info hash on the page's side), replacing one with the same id. What the page
    /// sends is checked here once, so a bad request fails when the album opens and not mid-song.
    pub fn insert(&self, id: String, files: Vec<HttpFile>) -> Result<(), String> {
        if id.len() != 40 || !id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return Err("The album id isn't a 40 character lowercase hex string.".into());
        }
        if files.len() > MAX_FILES {
            return Err(format!("An album has at most {MAX_FILES} files."));
        }
        for file in &files {
            check_file(file, self.policy)?;
        }
        let mut albums = self.albums.lock().unwrap_or_else(|e| e.into_inner());
        albums.retain(|(known, _)| *known != id);
        albums.push_back((id, Arc::new(files)));
        if albums.len() > MAX_ALBUMS {
            albums.pop_front();
        }
        Ok(())
    }

    fn file(&self, id: &str, index: usize) -> Option<HttpFile> {
        let albums = self.albums.lock().unwrap_or_else(|e| e.into_inner());
        let (_, files) = albums.iter().find(|(known, _)| known == id)?;
        files.get(index).cloned()
    }

    #[cfg(test)]
    fn contains(&self, id: &str) -> bool {
        self.file(id, 0).is_some()
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.albums.lock().unwrap().len()
    }

    /// Answers the player's request for one file: the upstream's 200 or 206 with its body streamed through, 404 for a
    /// file nobody registered and 502 for everything the upstream or the checks refuse.
    pub async fn serve(&self, id: &str, index: usize, range: Option<&str>) -> Response {
        let Some(file) = self.file(id, index) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let range = range.and_then(|r| HeaderValue::from_str(r).ok());
        match self.fetch(&file, range).await {
            Some(res) => relay(res, &file.mime),
            None => StatusCode::BAD_GATEWAY.into_response(),
        }
    }

    /// One GET that follows redirects by hand, so every hop is checked. `None` when a hop is refused or fails.
    async fn fetch(
        &self,
        file: &HttpFile,
        range: Option<HeaderValue>,
    ) -> Option<reqwest::Response> {
        let mut url = Url::parse(&file.url).ok()?;
        let mut headers = request_headers(&file.headers);
        if let Some(range) = range {
            headers.insert(header::RANGE, range);
        }
        for _ in 0..=MAX_REDIRECTS {
            let res = tokio::time::timeout(HEADERS_TIMEOUT, self.hop(&url, &headers))
                .await
                .ok()??;
            if !res.status().is_redirection() {
                return Some(res);
            }
            let next = url
                .join(res.headers().get(header::LOCATION)?.to_str().ok()?)
                .ok()?;
            // Sign-in details stay with the origin they were meant for.
            if next.origin() != url.origin() {
                headers.remove(header::COOKIE);
                headers.remove(header::AUTHORIZATION);
            }
            url = next;
        }
        None
    }

    /// One request, to addresses that were checked and are the ones connected to.
    async fn hop(&self, url: &Url, headers: &header::HeaderMap) -> Option<reqwest::Response> {
        let mut client = reqwest::Client::builder()
            .redirect(redirect::Policy::none())
            // A proxy would resolve the name itself, past the addresses checked here.
            .no_proxy();
        if self.policy.public_only() {
            check_url(url).ok()?;
            let (domain, addresses) = public_addresses(url).await?;
            if let Some(domain) = domain {
                // The request goes to what was checked: a second lookup could answer differently.
                client = client.resolve_to_addrs(&domain, &addresses);
            }
        }
        client
            .build()
            .ok()?
            .get(url.clone())
            .headers(headers.clone())
            .send()
            .await
            .ok()
    }
}

/// The upstream's 200 or 206 as the player gets it; anything else is a 502.
fn relay(res: reqwest::Response, fallback_mime: &str) -> Response {
    let status = res.status();
    if status != StatusCode::OK && status != StatusCode::PARTIAL_CONTENT {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    // Only audio and image types are passed on: never html or script from a server.
    let served = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| is_media_type(v));
    let mut out = Response::builder().status(status).header(
        header::CONTENT_TYPE,
        served.as_deref().unwrap_or(fallback_mime),
    );
    for name in [
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(value) = res.headers().get(&name) {
            out = out.header(name, value);
        }
    }
    // Dropping the body, as the player does on a seek, drops the upstream request.
    out.body(Body::from_stream(res.bytes_stream()))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

/// Same rule as the desktop: audio or an image, never svg (it can carry script).
fn is_media_type(mime: &str) -> bool {
    let Some((kind, subtype)) = mime.split_once('/') else {
        return false;
    };
    matches!(kind, "audio" | "image")
        && !subtype.is_empty()
        && subtype
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'+' | b'-'))
        && mime != "image/svg+xml"
}

fn check_file(file: &HttpFile, policy: Policy) -> Result<(), String> {
    let url = Url::parse(&file.url).map_err(|_| "A track's link isn't a URL.".to_string())?;
    if policy.public_only() {
        check_url(&url)?;
    }
    if !is_media_type(&file.mime) {
        return Err(format!(
            "A track has a type that isn't audio or an image: {}.",
            file.mime
        ));
    }
    for (name, value) in &file.headers {
        if !TRACK_HEADERS.contains(&name.to_ascii_lowercase().as_str()) {
            return Err(format!("A track may not send the header {name}."));
        }
        if value.is_empty()
            || value.len() > MAX_HEADER_VALUE
            || !value.bytes().all(|b| (0x20..=0x7e).contains(&b))
        {
            return Err(format!("The header {name} has a value that isn't allowed."));
        }
    }
    Ok(())
}

/// The headers of the first request; names and values were checked at insert.
fn request_headers(pairs: &[(String, String)]) -> header::HeaderMap {
    let mut headers = header::HeaderMap::new();
    for (name, value) in pairs {
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(value),
        ) {
            headers.insert(name, value);
        }
    }
    headers
}

/// https, no odd port, no user info.
fn check_url(url: &Url) -> Result<(), String> {
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host().is_none()
    {
        return Err("A track's link must be plain https: no port and no user name.".into());
    }
    Ok(())
}

/// The host as the desktop's `isPrivateHost` sees a name: the user's own machine or LAN-style names.
fn is_private_name(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    host == "localhost"
        || !host.contains('.')
        || [".local", ".lan", ".home.arpa", ".internal"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
}

/// Resolves the host and refuses unless every address is public. Returns the domain to pin the request to those
/// addresses (an IP literal needs no pinning).
async fn public_addresses(url: &Url) -> Option<(Option<String>, Vec<SocketAddr>)> {
    let host = url.host_str()?;
    // The URL parser has already turned every spelling of an IP address into the canonical one.
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        return is_public(ip).then_some((None, Vec::new()));
    }
    if is_private_name(host) {
        return None;
    }
    let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host, 443)).await.ok()?.collect();
    // Every one: the client may connect to any of them.
    (!addresses.is_empty() && addresses.iter().all(|a| is_public(a.ip())))
        .then(|| (Some(host.to_owned()), addresses))
}

/// Whether the address is on the open internet: not the phone itself, not its network, not a special range.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return public_v4(v4);
            }
            let s = v6.segments();
            // Addresses that wrap an IPv4 one (NAT64 and 6to4) are as public as what they wrap.
            if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
                return public_v4(Ipv4Addr::from(((s[6] as u32) << 16) | s[7] as u32));
            }
            if s[0] == 0x2002 {
                return public_v4(Ipv4Addr::from(((s[1] as u32) << 16) | s[2] as u32));
            }
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || s[0] & 0xfe00 == 0xfc00 // fc00::/7, unique local
                || s[0] & 0xffc0 == 0xfe80) // fe80::/10, link-local
        }
    }
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    !(ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || a == 0 // "this network", including 0.0.0.0
        || a >= 240 // reserved
        || (a == 100 && (64..=127).contains(&b))) // 100.64.0.0/10, carrier-grade NAT
}

#[cfg(test)]
mod tests {
    use std::{
        net::{Ipv4Addr, SocketAddr},
        sync::{
            Arc, Mutex,
            atomic::{AtomicUsize, Ordering},
        },
    };

    use axum::{
        Router,
        body::Bytes,
        extract::{Path, State},
        http::{HeaderMap, StatusCode, header},
        response::{IntoResponse, Response},
        routing::get,
    };

    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef01234567";

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn public_addresses_only() {
        for private in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "255.255.255.255",
            "224.0.0.1",
            "::1",
            "::",
            "fc00::1",
            "fe80::1",
            "::ffff:192.168.1.1",
        ] {
            assert!(!is_public(ip(private)), "{private}");
        }
        for public in ["93.184.216.34", "2606:4700::1"] {
            assert!(is_public(ip(public)), "{public}");
        }
    }

    fn file(url: &str) -> HttpFile {
        HttpFile {
            url: url.into(),
            headers: Vec::new(),
            mime: "audio/mpeg".into(),
        }
    }

    fn with_header(name: &str, value: &str) -> HttpFile {
        HttpFile {
            headers: vec![(name.into(), value.into())],
            ..file("https://example.com/a.mp3")
        }
    }

    #[test]
    fn insert_checks_what_the_page_sends() {
        let albums = HttpAlbums::new(Policy::Public);
        let ok = || vec![file("https://example.com/a.mp3")];
        assert!(albums.insert(ID.into(), ok()).is_ok());

        for id in [
            "",
            "0123",
            &ID.to_uppercase(),
            &format!("{ID}0"),
            &ID.replace('0', "g"),
        ] {
            assert!(albums.insert(id.into(), ok()).is_err(), "id {id}");
        }

        let many = |n: usize| vec![file("https://example.com/a.mp3"); n];
        assert!(albums.insert(ID.into(), many(501)).is_ok());
        assert!(albums.insert(ID.into(), many(502)).is_err());

        for name in [
            "user-agent",
            "Referer",
            "origin",
            "accept-language",
            "COOKIE",
            "authorization",
        ] {
            assert!(
                albums
                    .insert(ID.into(), vec![with_header(name, "x")])
                    .is_ok(),
                "{name}"
            );
        }
        for name in ["host", "range", "x-anything", "content-length", ""] {
            assert!(
                albums
                    .insert(ID.into(), vec![with_header(name, "x")])
                    .is_err(),
                "{name}"
            );
        }
        for value in [
            "",
            "tab\there",
            "line\nbreak",
            "caf\u{e9}",
            &"x".repeat(2001),
        ] {
            assert!(
                albums
                    .insert(ID.into(), vec![with_header("cookie", value)])
                    .is_err(),
                "{value:?}"
            );
        }
        assert!(
            albums
                .insert(ID.into(), vec![with_header("cookie", &"x".repeat(2000))])
                .is_ok()
        );

        for mime in [
            "audio/mpeg",
            "audio/ogg",
            "image/png",
            "audio/x-m4a",
            "image/svg+x",
        ] {
            let f = HttpFile {
                mime: mime.into(),
                ..file("https://example.com/a")
            };
            assert!(albums.insert(ID.into(), vec![f]).is_ok(), "{mime}");
        }
        for mime in [
            "text/html",
            "image/svg+xml",
            "Audio/mpeg",
            "audio/",
            "audio/a/b",
            "audio/mpeg; x=y",
            "",
        ] {
            let f = HttpFile {
                mime: mime.into(),
                ..file("https://example.com/a")
            };
            assert!(albums.insert(ID.into(), vec![f]).is_err(), "{mime}");
        }

        for url in [
            "http://example.com/a",
            "https://example.com:8443/a",
            "https://user:pw@example.com/a",
            "https://user@example.com/a",
            "file:///etc/passwd",
            "not a url",
        ] {
            assert!(albums.insert(ID.into(), vec![file(url)]).is_err(), "{url}");
        }
        // The default port written out is no odd port.
        assert!(
            albums
                .insert(ID.into(), vec![file("https://example.com:443/a")])
                .is_ok()
        );
    }

    async fn spawn(router: Router) -> SocketAddr {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await });
        addr
    }

    fn local() -> HttpAlbums {
        HttpAlbums::new(Policy::AllowLocal)
    }

    async fn fetch(
        albums: &HttpAlbums,
        index: usize,
        range: Option<&str>,
    ) -> (StatusCode, HeaderMap, Bytes) {
        let res = albums.serve(ID, index, range).await;
        let (parts, body) = res.into_parts();
        let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
        (parts.status, parts.headers, bytes)
    }

    #[test]
    fn keeps_at_most_50_albums() {
        let albums = local();
        let id = |n: usize| format!("{n:040x}");
        for n in 0..50 {
            albums.insert(id(n), vec![file("http://x/")]).unwrap();
        }
        // Opening an album again makes it the newest, so the next one evicts the one after it.
        albums.insert(id(0), vec![file("http://x/")]).unwrap();
        albums.insert(id(50), vec![file("http://x/")]).unwrap();
        assert!(albums.contains(&id(0)));
        assert!(!albums.contains(&id(1)));
        assert!(albums.contains(&id(2)));
        assert!(albums.contains(&id(50)));
        assert_eq!(albums.len(), 50);
    }

    async fn ranged(headers: HeaderMap) -> Response {
        let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
        if range != Some("bytes=10-19") {
            return StatusCode::BAD_REQUEST.into_response();
        }
        (
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_RANGE, "bytes 10-19/100"),
                (header::ACCEPT_RANGES, "bytes"),
                (header::CONTENT_TYPE, "audio/mpeg"),
            ],
            vec![7u8; 10],
        )
            .into_response()
    }

    #[tokio::test]
    async fn passes_range_and_partial_answers_through() {
        let addr = spawn(Router::new().route("/a.mp3", get(ranged))).await;
        let albums = local();
        albums
            .insert(ID.into(), vec![file(&format!("http://{addr}/a.mp3"))])
            .unwrap();

        let (status, headers, body) = fetch(&albums, 0, Some("bytes=10-19")).await;
        assert_eq!(status, StatusCode::PARTIAL_CONTENT);
        assert_eq!(headers[header::CONTENT_RANGE], "bytes 10-19/100");
        assert_eq!(headers[header::CONTENT_LENGTH], "10");
        assert_eq!(headers[header::ACCEPT_RANGES], "bytes");
        assert_eq!(body.len(), 10);
    }

    #[tokio::test]
    async fn a_200_answer_to_a_ranged_request_is_passed_through() {
        let addr = spawn(Router::new().route("/a.mp3", get(|| async { vec![1u8; 100] }))).await;
        let albums = local();
        albums
            .insert(ID.into(), vec![file(&format!("http://{addr}/a.mp3"))])
            .unwrap();

        let (status, headers, body) = fetch(&albums, 0, Some("bytes=10-19")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_LENGTH], "100");
        assert!(!headers.contains_key(header::CONTENT_RANGE));
        assert_eq!(body.len(), 100);
    }

    type Seen = Arc<Mutex<Vec<HeaderMap>>>;

    async fn record(State(seen): State<Seen>, headers: HeaderMap) -> StatusCode {
        seen.lock().unwrap().push(headers);
        StatusCode::OK
    }

    #[tokio::test]
    async fn sends_the_track_headers() {
        let seen = Seen::default();
        let addr = spawn(
            Router::new()
                .route("/a.mp3", get(record))
                .with_state(seen.clone()),
        )
        .await;
        let albums = local();
        let track = HttpFile {
            headers: vec![
                ("User-Agent".into(), "Plugin/1".into()),
                ("referer".into(), "https://site.example/".into()),
                ("cookie".into(), "a=b".into()),
            ],
            ..file(&format!("http://{addr}/a.mp3"))
        };
        albums.insert(ID.into(), vec![track]).unwrap();

        assert_eq!(fetch(&albums, 0, None).await.0, StatusCode::OK);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0][header::USER_AGENT], "Plugin/1");
        assert_eq!(seen[0][header::REFERER], "https://site.example/");
        assert_eq!(seen[0][header::COOKIE], "a=b");
        assert!(!seen[0].contains_key(header::RANGE));
    }

    async fn hop(Path(left): Path<usize>) -> Response {
        if left == 0 {
            return "done".into_response();
        }
        (
            StatusCode::FOUND,
            [(header::LOCATION, format!("/hop/{}", left - 1))],
        )
            .into_response()
    }

    #[tokio::test]
    async fn follows_redirects_up_to_5() {
        let addr = spawn(Router::new().route("/hop/{left}", get(hop))).await;
        let albums = local();
        albums
            .insert(
                ID.into(),
                vec![
                    file(&format!("http://{addr}/hop/5")),
                    file(&format!("http://{addr}/hop/6")),
                ],
            )
            .unwrap();

        let (status, _, body) = fetch(&albums, 0, None).await;
        assert_eq!((status, &body[..]), (StatusCode::OK, &b"done"[..]));
        assert_eq!(fetch(&albums, 1, None).await.0, StatusCode::BAD_GATEWAY);
    }

    #[tokio::test]
    async fn a_redirect_to_another_origin_drops_cookie_and_authorization() {
        let elsewhere = Seen::default();
        let b = spawn(
            Router::new()
                .route("/a.mp3", get(record))
                .with_state(elsewhere.clone()),
        )
        .await;
        let first = Seen::default();
        let a = spawn(
            Router::new()
                .route(
                    "/start",
                    get(
                        move |State(seen): State<Seen>, headers: HeaderMap| async move {
                            seen.lock().unwrap().push(headers);
                            (
                                StatusCode::TEMPORARY_REDIRECT,
                                [(header::LOCATION, format!("http://{b}/a.mp3"))],
                            )
                        },
                    ),
                )
                .with_state(first.clone()),
        )
        .await;
        let albums = local();
        let track = HttpFile {
            headers: vec![
                ("cookie".into(), "a=b".into()),
                ("authorization".into(), "Bearer t".into()),
                ("user-agent".into(), "Plugin/1".into()),
            ],
            ..file(&format!("http://{a}/start"))
        };
        albums.insert(ID.into(), vec![track]).unwrap();

        assert_eq!(fetch(&albums, 0, None).await.0, StatusCode::OK);
        let first = first.lock().unwrap();
        assert_eq!(first[0][header::COOKIE], "a=b");
        assert_eq!(first[0][header::AUTHORIZATION], "Bearer t");
        let elsewhere = elsewhere.lock().unwrap();
        assert_eq!(elsewhere.len(), 1);
        assert!(!elsewhere[0].contains_key(header::COOKIE));
        assert!(!elsewhere[0].contains_key(header::AUTHORIZATION));
        assert_eq!(elsewhere[0][header::USER_AGENT], "Plugin/1");
    }

    #[tokio::test]
    async fn takes_the_type_from_the_upstream_only_when_it_is_audio_or_image() {
        let typed = |content_type: &'static str| {
            get(move || async move { ([(header::CONTENT_TYPE, content_type)], "x") })
        };
        let addr = spawn(
            Router::new()
                .route("/html", typed("text/html"))
                .route("/ogg", typed("Audio/OGG; codecs=opus"))
                .route("/svg", typed("image/svg+xml")),
        )
        .await;
        let albums = local();
        albums
            .insert(
                ID.into(),
                ["html", "ogg", "svg"]
                    .iter()
                    .map(|p| file(&format!("http://{addr}/{p}")))
                    .collect(),
            )
            .unwrap();

        let served = async |i| fetch(&albums, i, None).await.1[header::CONTENT_TYPE].clone();
        assert_eq!(served(0).await, "audio/mpeg");
        assert_eq!(served(1).await, "audio/ogg");
        assert_eq!(served(2).await, "audio/mpeg");
    }

    #[tokio::test]
    async fn public_policy_refuses_loopback_without_contacting_it() {
        let hits = Arc::new(AtomicUsize::new(0));
        let counted = hits.clone();
        let addr = spawn(Router::new().fallback(move || {
            let counted = counted.clone();
            async move {
                counted.fetch_add(1, Ordering::SeqCst);
            }
        }))
        .await;
        let albums = HttpAlbums::new(Policy::Public);
        albums
            .insert(
                ID.into(),
                vec![
                    file("https://127.0.0.1/a"),
                    file("https://localhost/a"),
                    file("https://[::1]/a"),
                ],
            )
            .unwrap();

        for index in 0..3 {
            assert_eq!(fetch(&albums, index, None).await.0, StatusCode::BAD_GATEWAY);
        }
        // Even with the upstream's own port the albums refuse: the port is checked at insert.
        assert!(
            albums
                .insert(
                    ID.into(),
                    vec![file(&format!("https://127.0.0.1:{}/a", addr.port()))]
                )
                .is_err()
        );
        assert_eq!(hits.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn private_names_are_refused_before_resolving() {
        for name in [
            "localhost",
            "printer",
            "nas.local",
            "x.lan",
            "a.home.arpa",
            "db.internal",
            "localhost.",
        ] {
            assert!(is_private_name(name), "{name}");
        }
        assert!(!is_private_name("audius.co"));
    }

    #[tokio::test]
    async fn loopback_is_refused_by_the_address_check_itself() {
        for url in [
            "https://127.0.0.1/a",
            "https://[::1]/a",
            "https://localhost/a",
            "https://0x7f.1/a",
        ] {
            let url = Url::parse(url).unwrap();
            assert!(public_addresses(&url).await.is_none(), "{url}");
        }
        let url = Url::parse("https://93.184.216.34/a").unwrap();
        assert_eq!(public_addresses(&url).await, Some((None, Vec::new())));
    }

    #[tokio::test]
    async fn unknown_album_or_index_is_404() {
        let addr = spawn(Router::new().fallback(|| async { "x" })).await;
        let albums = local();
        albums
            .insert(ID.into(), vec![file(&format!("http://{addr}/a"))])
            .unwrap();

        assert_eq!(fetch(&albums, 1, None).await.0, StatusCode::NOT_FOUND);
        let other = albums.serve(&"f".repeat(40), 0, None).await;
        assert_eq!(other.status(), StatusCode::NOT_FOUND);
    }
}
