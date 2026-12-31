// Plays the tracks of http albums (plain https audio files a plugin found) on the phone: the native player asks the
// loopback stream server (stream.rs) for `/http/<token>/<album>/<track>` and this proxies the request to the
// upstream with the player's Range, as the desktop does (src/main/http-source.ts). The URLs and headers come from
// plugins, so nothing here trusts them: https only, no odd port or user info, public addresses only on every hop,
// at most 5 redirects, no sign-in details sent to another origin, audio and image types only.
//
// Unlike the desktop there is no probing or caching of files: the player's Range goes through and the upstream's 200 or
// 206 comes back as it is. ExoPlayer skips the bytes itself when a server ignores Range.
//
// A track that is an HLS playlist (hls.rs) is the one thing cached: its pieces are fetched like audio files, one request
// each, through the same checks. The player gets the playlist with every piece pointing back at this server.
//
// A track may come without its link (an empty `url`): its plugin finds the file only when it is played. Then the player's
// request asks the page for it (`on_pending`) and waits until the page gives it (`resolve`).
use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    body::{Body, Bytes},
    http::{HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use futures_util::{StreamExt, stream};
use reqwest::{Url, redirect};
use serde::Deserialize;

use tokio::sync::Notify;

use crate::hls::{self, HLS_MIME, MAX_PLAYLIST_BYTES, Playlist};

const MAX_ALBUMS: usize = 50;
/// 500 tracks and a cover.
const MAX_FILES: usize = 501;
const MAX_REDIRECTS: usize = 5;
const MAX_HEADER_VALUE: usize = 2000;
/// Waiting for the server to start answering; the body itself can take as long as the song plays.
const HEADERS_TIMEOUT: Duration = Duration::from_secs(20);
const PLAYLIST_TTL: Duration = Duration::from_secs(10 * 60);
/// How long a request for a track without its link waits for the page to find it.
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(20);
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

#[derive(Clone, Deserialize)]
pub struct HttpFile {
    /// Empty for a track whose link the page finds when it is played (see [`HttpAlbums::resolve`]).
    pub url: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    /// What to call the file when the upstream doesn't say (or says something that isn't audio or an image).
    pub mime: String,
}

struct CachedPlaylist {
    at: Instant,
    playlist: Playlist,
    /// Where the playlist came from (after redirects): a piece gets the track's sign-in details only on this origin.
    origin: String,
    /// Piece 0 is the EXT-X-MAP (the init segment), whatever its file extension says.
    map_first: bool,
}

/// The albums the page opened, newest last, at most [`MAX_ALBUMS`].
pub struct HttpAlbums {
    policy: Policy,
    albums: Mutex<VecDeque<(String, Arc<Vec<HttpFile>>)>>,
    /// The playlists of HLS tracks, by album and file index; they go when their album does.
    playlists: Mutex<HashMap<(String, usize), Arc<CachedPlaylist>>>,
    /// Told when a track without its link is asked for: the page then looks it up.
    on_pending: Mutex<Option<OnPending>>,
    /// Tracks without their link that the page was asked for, so it is asked once.
    asked: Mutex<HashSet<(String, usize)>>,
    /// Tracks whose link the page couldn't find: the waiting request fails at once.
    failed: Mutex<HashSet<(String, usize)>>,
    /// Wakes the requests waiting for a link after every [`HttpAlbums::resolve`].
    resolved: Notify,
}

pub type OnPending = Arc<dyn Fn(&str, usize) + Send + Sync>;

impl HttpAlbums {
    pub fn new(policy: Policy) -> Self {
        HttpAlbums {
            policy,
            albums: Mutex::new(VecDeque::new()),
            playlists: Mutex::new(HashMap::new()),
            on_pending: Mutex::new(None),
            asked: Mutex::new(HashSet::new()),
            failed: Mutex::new(HashSet::new()),
            resolved: Notify::new(),
        }
    }

    pub fn set_on_pending(&self, on_pending: OnPending) {
        *self.on_pending.lock().unwrap_or_else(|e| e.into_inner()) = Some(on_pending);
    }

    /// Gives the link of a track that came without one (`None`: the page couldn't find it). The file is checked like
    /// the album's, and is a plain file: an HLS track has to be known when the album opens.
    pub fn resolve(&self, id: &str, index: usize, file: Option<HttpFile>) -> Result<(), String> {
        let key = (id.to_owned(), index);
        match file {
            None => {
                self.failed
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(key);
            }
            Some(file) => {
                if file.url.is_empty() || file.mime == HLS_MIME {
                    return Err("A track's file must be a plain audio link.".into());
                }
                check_file(&file, self.policy)?;
                let mut albums = self.albums.lock().unwrap_or_else(|e| e.into_inner());
                let Some((_, files)) = albums.iter_mut().find(|(known, _)| known == id) else {
                    return Err("That album isn't open any more.".into());
                };
                if !files.get(index).is_some_and(|f| f.url.is_empty()) {
                    return Err("That track already has its file.".into());
                }
                let mut updated = (**files).clone();
                updated[index] = file;
                *files = Arc::new(updated);
            }
        }
        self.resolved.notify_waiters();
        Ok(())
    }

    /// The file of a track without its link once the page found it; `None` when it couldn't, or took too long.
    async fn wait_for_link(&self, id: &str, index: usize) -> Option<HttpFile> {
        let key = (id.to_owned(), index);
        let deadline = tokio::time::Instant::now() + RESOLVE_TIMEOUT;
        let first_ask = self
            .asked
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key.clone());
        if first_ask {
            let on_pending = self
                .on_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(on_pending) = on_pending {
                on_pending(id, index);
            }
        }
        loop {
            // Listening before looking, so a link given in between isn't missed.
            let notified = self.resolved.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let file = self.file(id, index)?;
            if !file.url.is_empty() {
                return Some(file);
            }
            if self
                .failed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&key)
            {
                // Playing it again later asks the page again.
                self.asked
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&key);
                return None;
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                self.asked
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&key);
                return None;
            }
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
        // The files may differ from the album this replaces, and so may the playlists and the links asked for.
        self.forget_playlists(&id);
        self.asked
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|(known, _)| *known != id);
        self.failed
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|(known, _)| *known != id);
        albums.push_back((id, Arc::new(files)));
        if albums.len() > MAX_ALBUMS
            && let Some((evicted, _)) = albums.pop_front()
        {
            self.forget_playlists(&evicted);
        }
        Ok(())
    }

    fn forget_playlists(&self, id: &str) {
        let mut playlists = self.playlists.lock().unwrap_or_else(|e| e.into_inner());
        playlists.retain(|(known, _), _| known != id);
    }

    fn cached(&self, id: &str, index: usize) -> Option<Arc<CachedPlaylist>> {
        let playlists = self.playlists.lock().unwrap_or_else(|e| e.into_inner());
        playlists.get(&(id.to_owned(), index)).cloned()
    }

    fn store(&self, id: &str, index: usize, playlist: Playlist, url: &Url) -> Arc<CachedPlaylist> {
        let cached = Arc::new(CachedPlaylist {
            at: Instant::now(),
            map_first: playlist
                .lines
                .iter()
                .any(|line| line.trim().starts_with("#EXT-X-MAP:")),
            playlist,
            origin: url.origin().ascii_serialization(),
        });
        let mut playlists = self.playlists.lock().unwrap_or_else(|e| e.into_inner());
        playlists.insert((id.to_owned(), index), cached.clone());
        cached
    }

    /// Tests only: puts a playlist in place as if the track's URL had served it from `playlist_url`.
    #[cfg(test)]
    fn seed_playlist(&self, id: &str, index: usize, text: &str, playlist_url: &str) {
        let url = Url::parse(playlist_url).unwrap();
        self.store(id, index, hls::parse(text, &url).unwrap(), &url);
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
    /// file nobody registered and 502 for everything the upstream or the checks refuse. A file that is an HLS playlist
    /// is answered with the playlist, its pieces rewritten to `<base>/<id>/<index>/<n>` (see [`Self::serve_part`]).
    pub async fn serve(&self, base: &str, id: &str, index: usize, range: Option<&str>) -> Response {
        let Some(mut file) = self.file(id, index) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if file.url.is_empty() {
            let Some(found) = self.wait_for_link(id, index).await else {
                return StatusCode::BAD_GATEWAY.into_response();
            };
            file = found;
        }
        if file.mime == HLS_MIME || self.cached(id, index).is_some() {
            return self.serve_playlist(base, id, index, &file).await;
        }
        let range = range.and_then(|r| HeaderValue::from_str(r).ok());
        let Some(mut res) = self.fetch(&file, range).await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };
        let served = bare_type(&res);
        // The upstream may turn out to serve a playlist where the plugin promised audio.
        if served.as_deref().is_some_and(hls::is_hls_type) {
            return self.serve_playlist(base, id, index, &file).await;
        }
        let mut head = Vec::new();
        if res.status() == StatusCode::OK && !served.as_deref().is_some_and(is_media_type) {
            head = first_bytes(&mut res).await;
            if head.concat().starts_with(b"#EXTM3U") {
                return self.serve_playlist(base, id, index, &file).await;
            }
        }
        relay(res, &file.mime, head)
    }

    /// Answers the player's request for one piece of an HLS track's playlist: the upstream's 200 or 206 with the
    /// piece's type fixed by us, 404 for a piece that isn't in the playlist and 502 for everything refused.
    pub async fn serve_part(
        &self,
        id: &str,
        index: usize,
        part: usize,
        range: Option<&str>,
    ) -> Response {
        let Some(file) = self.file(id, index) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        // Only a playlist has pieces: the page said so, or an earlier request found it out.
        if file.mime != HLS_MIME && self.cached(id, index).is_none() {
            return StatusCode::NOT_FOUND.into_response();
        }
        let Some(mut cached) = self.playlist(id, index, &file, false).await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };
        let Some(mut url) = cached.playlist.pieces.get(part).cloned() else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let range = range.and_then(|r| HeaderValue::from_str(r).ok());
        let mut res = self.fetch_piece(&file, &cached, &url, range.clone()).await;
        // A link that has gone stale (signed URLs expire): learn it again from the playlist, once.
        if res.as_ref().is_some_and(|res| {
            matches!(
                res.status(),
                StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::GONE
            )
        }) {
            let Some(fresh) = self.playlist(id, index, &file, true).await else {
                return StatusCode::BAD_GATEWAY.into_response();
            };
            if let Some(next) = fresh.playlist.pieces.get(part) {
                url = next.clone();
            }
            cached = fresh;
            res = self.fetch_piece(&file, &cached, &url, range).await;
        }
        match res {
            Some(res) => {
                let mime = if part == 0 && cached.map_first {
                    "audio/mp4"
                } else {
                    hls::piece_mime(&url)
                };
                relay_as(res, mime, Vec::new())
            }
            None => StatusCode::BAD_GATEWAY.into_response(),
        }
    }

    async fn serve_playlist(
        &self,
        base: &str,
        id: &str,
        index: usize,
        file: &HttpFile,
    ) -> Response {
        let Some(cached) = self.playlist(id, index, file, false).await else {
            return StatusCode::BAD_GATEWAY.into_response();
        };
        let text = hls::rewrite(&cached.playlist, |n| format!("{base}/{id}/{index}/{n}"));
        Response::builder()
            .header(header::CONTENT_TYPE, HLS_MIME)
            .header(header::CONTENT_LENGTH, text.len())
            .body(Body::from(text))
            .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
    }

    /// The track's playlist: the cached one while it is fresh, otherwise (or when `force`d) fetched and parsed again.
    /// `None` when the upstream or the playlist is refused.
    async fn playlist(
        &self,
        id: &str,
        index: usize,
        file: &HttpFile,
        force: bool,
    ) -> Option<Arc<CachedPlaylist>> {
        if !force
            && let Some(cached) = self
                .cached(id, index)
                .filter(|c| c.at.elapsed() < PLAYLIST_TTL)
        {
            return Some(cached);
        }
        let mut res = self.fetch(file, None).await?;
        if res.status() != StatusCode::OK {
            return None;
        }
        let text = read_playlist(&mut res).await?;
        // Relative addresses are the playlist's own, wherever the redirects led.
        let url = res.url().clone();
        let playlist = hls::parse(&text, &url).ok()?;
        Some(self.store(id, index, playlist, &url))
    }

    /// One piece, with the track's headers where they belong: Cookie and Authorization only go to a piece on the origin
    /// of both the track and the playlist.
    async fn fetch_piece(
        &self,
        file: &HttpFile,
        cached: &CachedPlaylist,
        url: &Url,
        range: Option<HeaderValue>,
    ) -> Option<reqwest::Response> {
        let mut headers = request_headers(&file.headers);
        let piece = url.origin().ascii_serialization();
        let track = Url::parse(&file.url).ok()?.origin().ascii_serialization();
        if piece != track || piece != cached.origin {
            headers.remove(header::COOKIE);
            headers.remove(header::AUTHORIZATION);
        }
        self.get(url.clone(), headers, range).await
    }

    async fn fetch(
        &self,
        file: &HttpFile,
        range: Option<HeaderValue>,
    ) -> Option<reqwest::Response> {
        let url = Url::parse(&file.url).ok()?;
        self.get(url, request_headers(&file.headers), range).await
    }

    /// One GET that follows redirects by hand, so every hop is checked. `None` when a hop is refused or fails.
    async fn get(
        &self,
        mut url: Url,
        mut headers: header::HeaderMap,
        range: Option<HeaderValue>,
    ) -> Option<reqwest::Response> {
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

fn bare_type(res: &reqwest::Response) -> Option<String> {
    res.headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(|v| v.trim().to_ascii_lowercase())
}

/// The upstream's 200 or 206 as the player gets it, `head` (what was already read off the start of its body) first;
/// anything else is a 502.
fn relay(res: reqwest::Response, fallback_mime: &str, head: Vec<Bytes>) -> Response {
    // Only audio and image types are passed on: never html or script from a server.
    let served = bare_type(&res).filter(|v| is_media_type(v));
    relay_as(res, served.as_deref().unwrap_or(fallback_mime), head)
}

/// Like [`relay`], with the type fixed by us (HLS pieces) instead of the upstream's.
fn relay_as(res: reqwest::Response, mime: &str, head: Vec<Bytes>) -> Response {
    let status = res.status();
    if status != StatusCode::OK && status != StatusCode::PARTIAL_CONTENT {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    let mut out = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime);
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
    let body = stream::iter(head.into_iter().map(Ok)).chain(res.bytes_stream());
    out.body(Body::from_stream(body))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

/// Reads the start of the body (at least 7 bytes if there are that many), to tell a playlist from audio. What was
/// read is handed back to go in front of the rest.
async fn first_bytes(res: &mut reqwest::Response) -> Vec<Bytes> {
    let mut head = Vec::new();
    let mut len = 0;
    while len < 7 {
        match res.chunk().await {
            Ok(Some(chunk)) => {
                len += chunk.len();
                head.push(chunk);
            }
            _ => break,
        }
    }
    head
}

/// The playlist text; a body over the cap is refused as it comes in, before it is all in memory.
async fn read_playlist(res: &mut reqwest::Response) -> Option<String> {
    if res
        .content_length()
        .is_some_and(|n| n > MAX_PLAYLIST_BYTES as u64)
    {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if body.len() + chunk.len() > MAX_PLAYLIST_BYTES {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(String::from_utf8_lossy(&body).into_owned())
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
    // A track without its link gets it later, through the same check (see `HttpAlbums::resolve`).
    if !file.url.is_empty() {
        let url = Url::parse(&file.url).map_err(|_| "A track's link isn't a URL.".to_string())?;
        if policy.public_only() {
            check_url(&url)?;
        }
    }
    if file.mime != HLS_MIME && !is_media_type(&file.mime) {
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
    use crate::hls::HLS_MIME;

    const ID: &str = "0123456789abcdef0123456789abcdef01234567";
    /// What the stream server tells the album to point its HLS pieces at.
    const BASE: &str = "http://127.0.0.1:4321/http/tok";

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
        let res = albums.serve(BASE, ID, index, range).await;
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

    /// An album of one track that came without its link; `asked` hears every time the page is asked for it.
    fn pending_album() -> (
        Arc<HttpAlbums>,
        tokio::sync::mpsc::UnboundedReceiver<(String, usize)>,
    ) {
        let albums = Arc::new(local());
        albums.insert(ID.into(), vec![file("")]).unwrap();
        let (tell, asked) = tokio::sync::mpsc::unbounded_channel();
        albums.set_on_pending(Arc::new(move |id, index| {
            let _ = tell.send((id.to_owned(), index));
        }));
        (albums, asked)
    }

    #[tokio::test]
    async fn a_track_without_its_link_asks_the_page_and_plays_once_it_comes() {
        let addr = spawn(Router::new().route("/a.mp3", get(ranged))).await;
        let (albums, mut asked) = pending_album();
        let answering = albums.clone();
        tokio::spawn(async move {
            let (id, index) = asked.recv().await.unwrap();
            assert_eq!((id.as_str(), index), (ID, 0));
            answering
                .resolve(&id, index, Some(file(&format!("http://{addr}/a.mp3"))))
                .unwrap();
        });

        let (status, headers, _) = fetch(&albums, 0, Some("bytes=10-19")).await;
        assert_eq!(status, StatusCode::PARTIAL_CONTENT);
        assert_eq!(headers[header::CONTENT_RANGE], "bytes 10-19/100");
        // Found once, it plays straight away the next time.
        assert_eq!(
            fetch(&albums, 0, Some("bytes=10-19")).await.0,
            StatusCode::PARTIAL_CONTENT
        );
    }

    #[tokio::test]
    async fn a_link_the_page_cant_find_fails_the_request_and_is_asked_for_again_next_time() {
        let (albums, mut asked) = pending_album();
        let answering = albums.clone();
        tokio::spawn(async move {
            while let Some((id, index)) = asked.recv().await {
                answering.resolve(&id, index, None).unwrap();
            }
        });
        assert_eq!(fetch(&albums, 0, None).await.0, StatusCode::BAD_GATEWAY);
        assert_eq!(fetch(&albums, 0, None).await.0, StatusCode::BAD_GATEWAY);
    }

    #[test]
    fn a_link_from_the_page_is_checked() {
        let albums = HttpAlbums::new(Policy::Public);
        albums
            .insert(ID.into(), vec![file(""), file("https://example.com/b.mp3")])
            .unwrap();
        let hls = HttpFile {
            mime: HLS_MIME.into(),
            ..file("https://example.com/a.m3u8")
        };
        assert!(albums.resolve(ID, 0, Some(hls)).is_err(), "HLS");
        assert!(
            albums
                .resolve(ID, 0, Some(file("http://example.com/a.mp3")))
                .is_err(),
            "plain http"
        );
        assert!(albums.resolve(ID, 0, Some(file(""))).is_err(), "no link");
        assert!(
            albums
                .resolve(ID, 1, Some(file("https://example.com/c.mp3")))
                .is_err(),
            "has one"
        );
        assert!(
            albums
                .resolve(
                    &ID.replace('0', "f"),
                    0,
                    Some(file("https://example.com/a.mp3"))
                )
                .is_err()
        );
        assert!(
            albums
                .resolve(ID, 0, Some(file("https://example.com/a.mp3")))
                .is_ok()
        );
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
        let other = albums.serve(BASE, &"f".repeat(40), 0, None).await;
        assert_eq!(other.status(), StatusCode::NOT_FOUND);
    }

    fn hls_file(url: &str) -> HttpFile {
        HttpFile {
            mime: HLS_MIME.into(),
            ..file(url)
        }
    }

    /// A VOD playlist: an init segment and one segment per name.
    fn vod(map: &str, segments: &[&str]) -> String {
        let mut text = format!("#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI=\"{map}\"\n");
        for segment in segments {
            text += &format!("#EXTINF:10.0,\n{segment}\n");
        }
        text + "#EXT-X-ENDLIST\n"
    }

    fn playlist_route<S: Clone + Send + Sync + 'static>(
        text: String,
    ) -> axum::routing::MethodRouter<S> {
        get(move || {
            let text = text.clone();
            async move { ([(header::CONTENT_TYPE, HLS_MIME)], text) }
        })
    }

    async fn part(
        albums: &HttpAlbums,
        index: usize,
        part: usize,
        range: Option<&str>,
    ) -> (StatusCode, HeaderMap, Bytes) {
        let res = albums.serve_part(ID, index, part, range).await;
        let (parts, body) = res.into_parts();
        let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
        (parts.status, parts.headers, bytes)
    }

    #[tokio::test]
    async fn serves_rewritten_playlist() {
        let hits = Arc::new(AtomicUsize::new(0));
        let counted = hits.clone();
        let text = vod("init.mp4", &["seg0.m4s", "seg1.m4s"]);
        let addr = spawn(Router::new().route(
            "/p.m3u8",
            get(move || {
                counted.fetch_add(1, Ordering::SeqCst);
                let text = text.clone();
                async move { ([(header::CONTENT_TYPE, HLS_MIME)], text) }
            }),
        ))
        .await;
        let albums = local();
        albums
            .insert(ID.into(), vec![hls_file(&format!("http://{addr}/p.m3u8"))])
            .unwrap();

        let (status, headers, body) = fetch(&albums, 0, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], HLS_MIME);
        assert_eq!(headers[header::CONTENT_LENGTH], body.len().to_string());
        let expected = format!(
            "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI=\"{BASE}/{ID}/0/0\"\n#EXTINF:10.0,\n{BASE}/{ID}/0/1\n\
#EXTINF:10.0,\n{BASE}/{ID}/0/2\n#EXT-X-ENDLIST\n"
        );
        assert_eq!(String::from_utf8(body.to_vec()).unwrap(), expected);

        // The player asking again (a Range or not) is answered from the cache.
        assert_eq!(fetch(&albums, 0, Some("bytes=0-9")).await.0, StatusCode::OK);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn resolves_pieces_against_the_final_playlist_url() {
        let addr = spawn(
            Router::new()
                .route(
                    "/start",
                    get(|| async { (StatusCode::FOUND, [(header::LOCATION, "/deep/dir/p.m3u8")]) }),
                )
                .route(
                    "/deep/dir/p.m3u8",
                    playlist_route(vod("../init.mp4", &["s0.m4s"])),
                )
                .route("/deep/init.mp4", get(|| async { "init" }))
                .route("/deep/dir/s0.m4s", get(|| async { "seg0" })),
        )
        .await;
        let albums = local();
        albums
            .insert(ID.into(), vec![hls_file(&format!("http://{addr}/start"))])
            .unwrap();

        assert_eq!(fetch(&albums, 0, None).await.0, StatusCode::OK);
        assert_eq!(&part(&albums, 0, 0, None).await.2[..], b"init");
        assert_eq!(&part(&albums, 0, 1, None).await.2[..], b"seg0");
    }

    #[tokio::test]
    async fn detects_hls_from_upstream_type() {
        let text = vod("init.mp4", &["seg0.m4s"]);
        let typed = |content_type: &'static str, text: String| {
            get(move || {
                let text = text.clone();
                async move { ([(header::CONTENT_TYPE, content_type)], text) }
            })
        };
        let addr = spawn(
            Router::new()
                .route(
                    "/typed",
                    typed("Application/X-MPEGURL; charset=utf-8", text.clone()),
                )
                .route("/sniffed", typed("application/octet-stream", text.clone()))
                .route(
                    "/blob",
                    typed("application/octet-stream", "plain bytes".into()),
                )
                .route("/audio", typed("audio/mpeg", text)),
        )
        .await;
        let albums = local();
        albums
            .insert(
                ID.into(),
                ["typed", "sniffed", "blob", "audio"]
                    .iter()
                    .map(|p| file(&format!("http://{addr}/{p}")))
                    .collect(),
            )
            .unwrap();

        for index in [0, 1] {
            let (status, headers, body) = fetch(&albums, index, None).await;
            assert_eq!(status, StatusCode::OK, "{index}");
            assert_eq!(headers[header::CONTENT_TYPE], HLS_MIME, "{index}");
            assert!(
                String::from_utf8_lossy(&body).contains(&format!("{BASE}/{ID}/{index}/1")),
                "{index}"
            );
        }
        // A file that isn't a playlist keeps being relayed whole, as audio.
        let (status, headers, body) = fetch(&albums, 2, None).await;
        assert_eq!((status, &body[..]), (StatusCode::OK, &b"plain bytes"[..]));
        assert_eq!(headers[header::CONTENT_TYPE], "audio/mpeg");
        // And one the upstream calls audio is never sniffed.
        let (_, headers, body) = fetch(&albums, 3, None).await;
        assert_eq!(headers[header::CONTENT_TYPE], "audio/mpeg");
        assert!(body.starts_with(b"#EXTM3U"));
    }

    async fn ranged_piece(headers: HeaderMap) -> Response {
        let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
        if range != Some("bytes=10-19") {
            return StatusCode::BAD_REQUEST.into_response();
        }
        (
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_RANGE, "bytes 10-19/100"),
                (header::CONTENT_TYPE, "application/octet-stream"),
            ],
            vec![7u8; 10],
        )
            .into_response()
    }

    #[tokio::test]
    async fn serves_piece_with_range() {
        let addr = spawn(
            Router::new()
                .route(
                    "/p.m3u8",
                    playlist_route(vod("init.aac", &["s0.m4s", "s1.aac", "s2.ts"])),
                )
                .route("/init.aac", get(ranged_piece))
                .route("/s0.m4s", get(ranged_piece))
                .route("/s1.aac", get(ranged_piece))
                .route("/s2.ts", get(ranged_piece)),
        )
        .await;
        let albums = local();
        albums
            .insert(ID.into(), vec![hls_file(&format!("http://{addr}/p.m3u8"))])
            .unwrap();

        // The init segment is always audio/mp4; the others go by their extension.
        for (n, mime) in [
            (0, "audio/mp4"),
            (1, "audio/mp4"),
            (2, "audio/aac"),
            (3, "video/mp2t"),
        ] {
            let (status, headers, body) = part(&albums, 0, n, Some("bytes=10-19")).await;
            assert_eq!(status, StatusCode::PARTIAL_CONTENT, "{n}");
            assert_eq!(headers[header::CONTENT_TYPE], mime, "{n}");
            assert_eq!(headers[header::CONTENT_RANGE], "bytes 10-19/100", "{n}");
            assert_eq!(body.len(), 10, "{n}");
        }
    }

    #[tokio::test]
    async fn unknown_pieces_are_404() {
        let addr = spawn(
            Router::new()
                .route("/p.m3u8", playlist_route(vod("init.mp4", &["s0.m4s"])))
                .route("/a.mp3", get(|| async { "x" })),
        )
        .await;
        let albums = local();
        albums
            .insert(
                ID.into(),
                vec![
                    hls_file(&format!("http://{addr}/p.m3u8")),
                    file(&format!("http://{addr}/a.mp3")),
                ],
            )
            .unwrap();

        assert_eq!(part(&albums, 0, 2, None).await.0, StatusCode::NOT_FOUND);
        assert_eq!(part(&albums, 5, 0, None).await.0, StatusCode::NOT_FOUND);
        // A plain audio file has no pieces.
        assert_eq!(part(&albums, 1, 0, None).await.0, StatusCode::NOT_FOUND);
        let other = albums.serve_part(&"f".repeat(40), 0, 0, None).await;
        assert_eq!(other.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn refetches_playlist_once_on_stale_piece() {
        struct Upstream {
            playlists: AtomicUsize,
            old_pieces: AtomicUsize,
            new_pieces: AtomicUsize,
        }
        let upstream = Arc::new(Upstream {
            playlists: AtomicUsize::new(0),
            old_pieces: AtomicUsize::new(0),
            new_pieces: AtomicUsize::new(0),
        });
        let app = Router::new()
            .route(
                "/p.m3u8",
                get(|State(u): State<Arc<Upstream>>| async move {
                    let nth = u.playlists.fetch_add(1, Ordering::SeqCst);
                    let segment = if nth == 0 { "old.m4s" } else { "new.m4s" };
                    (
                        [(header::CONTENT_TYPE, HLS_MIME)],
                        vod("init.mp4", &[segment]),
                    )
                }),
            )
            .route(
                "/old.m4s",
                get(|State(u): State<Arc<Upstream>>| async move {
                    u.old_pieces.fetch_add(1, Ordering::SeqCst);
                    StatusCode::FORBIDDEN
                }),
            )
            .route(
                "/new.m4s",
                get(|State(u): State<Arc<Upstream>>| async move {
                    u.new_pieces.fetch_add(1, Ordering::SeqCst);
                    "fresh"
                }),
            )
            .route("/init.mp4", get(|| async { "init" }))
            .with_state(upstream.clone());
        let addr = spawn(app).await;
        let albums = local();
        albums
            .insert(ID.into(), vec![hls_file(&format!("http://{addr}/p.m3u8"))])
            .unwrap();

        let (status, _, body) = part(&albums, 0, 1, None).await;
        assert_eq!((status, &body[..]), (StatusCode::OK, &b"fresh"[..]));
        assert_eq!(upstream.playlists.load(Ordering::SeqCst), 2);
        assert_eq!(upstream.old_pieces.load(Ordering::SeqCst), 1);
        assert_eq!(upstream.new_pieces.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn gives_up_when_the_refreshed_piece_is_stale_too() {
        let playlists = Arc::new(AtomicUsize::new(0));
        let counted = playlists.clone();
        let text = vod("init.mp4", &["gone.m4s"]);
        let addr = spawn(
            Router::new()
                .route(
                    "/p.m3u8",
                    get(move || {
                        counted.fetch_add(1, Ordering::SeqCst);
                        let text = text.clone();
                        async move { ([(header::CONTENT_TYPE, HLS_MIME)], text) }
                    }),
                )
                .route("/gone.m4s", get(|| async { StatusCode::NOT_FOUND })),
        )
        .await;
        let albums = local();
        albums
            .insert(ID.into(), vec![hls_file(&format!("http://{addr}/p.m3u8"))])
            .unwrap();

        assert_eq!(part(&albums, 0, 1, None).await.0, StatusCode::BAD_GATEWAY);
        assert_eq!(playlists.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn refuses_private_piece() {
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
            .insert(ID.into(), vec![hls_file("https://example.com/p.m3u8")])
            .unwrap();
        albums.seed_playlist(
            ID,
            0,
            &vod(
                // Refused by the address check (an IP literal, so no DNS); nothing here could receive it anyway.
                "https://10.0.0.1/seg.m4s",
                // A piece the local server can receive, so the counter below can tell: only the https and port
                // checks stand between it and a request.
                &[&format!("http://{addr}/s.m4s")],
            ),
            "https://example.com/p.m3u8",
        );

        assert_eq!(part(&albums, 0, 0, None).await.0, StatusCode::BAD_GATEWAY);
        assert_eq!(part(&albums, 0, 1, None).await.0, StatusCode::BAD_GATEWAY);
        assert_eq!(hits.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn pieces_get_the_track_s_sign_in_only_on_its_own_origin() {
        let elsewhere = Seen::default();
        let b = spawn(
            Router::new()
                .route("/seg1.m4s", get(record))
                .with_state(elsewhere.clone()),
        )
        .await;
        let home = Seen::default();
        let a = spawn(
            Router::new()
                .route(
                    "/p.m3u8",
                    playlist_route(vod("seg0.m4s", &[&format!("http://{b}/seg1.m4s")])),
                )
                .route("/seg0.m4s", get(record))
                .with_state(home.clone()),
        )
        .await;
        let albums = local();
        let track = HttpFile {
            headers: vec![
                ("Cookie".into(), "a=b".into()),
                ("authorization".into(), "Bearer t".into()),
                ("user-agent".into(), "Plugin/1".into()),
            ],
            ..hls_file(&format!("http://{a}/p.m3u8"))
        };
        albums.insert(ID.into(), vec![track]).unwrap();

        assert_eq!(part(&albums, 0, 0, None).await.0, StatusCode::OK);
        assert_eq!(part(&albums, 0, 1, None).await.0, StatusCode::OK);
        let home = home.lock().unwrap();
        assert_eq!(home[0][header::COOKIE], "a=b");
        assert_eq!(home[0][header::AUTHORIZATION], "Bearer t");
        let elsewhere = elsewhere.lock().unwrap();
        assert_eq!(elsewhere.len(), 1);
        assert!(!elsewhere[0].contains_key(header::COOKIE));
        assert!(!elsewhere[0].contains_key(header::AUTHORIZATION));
        assert_eq!(elsewhere[0][header::USER_AGENT], "Plugin/1");
    }

    #[tokio::test]
    async fn pieces_on_the_track_s_origin_get_no_sign_in_when_the_playlist_came_from_elsewhere() {
        let seen = Seen::default();
        let a = spawn(
            Router::new()
                .route("/seg0.m4s", get(record))
                .with_state(seen.clone()),
        )
        .await;
        let albums = local();
        let track = HttpFile {
            headers: vec![("cookie".into(), "a=b".into())],
            ..hls_file(&format!("http://{a}/start"))
        };
        albums.insert(ID.into(), vec![track]).unwrap();
        // The playlist's final address (after a redirect) is on another origin than the track's.
        albums.seed_playlist(
            ID,
            0,
            &vod(&format!("http://{a}/seg0.m4s"), &[]),
            "http://127.0.0.1:1/p.m3u8",
        );

        assert_eq!(part(&albums, 0, 0, None).await.0, StatusCode::OK);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert!(!seen[0].contains_key(header::COOKIE));
    }

    #[tokio::test]
    async fn pieces_get_no_sign_in_when_the_track_s_url_redirected_to_a_playlist_on_another_host() {
        let seen = Seen::default();
        let b = spawn(
            Router::new()
                .route("/p.m3u8", playlist_route(vod("seg0.m4s", &[])))
                .route("/seg0.m4s", get(record))
                .with_state(seen.clone()),
        )
        .await;
        let a = spawn(Router::new().route(
            "/start",
            get(move || async move {
                (
                    StatusCode::FOUND,
                    [(header::LOCATION, format!("http://{b}/p.m3u8"))],
                )
            }),
        ))
        .await;
        let albums = local();
        let track = HttpFile {
            headers: vec![
                ("cookie".into(), "a=b".into()),
                ("authorization".into(), "Bearer t".into()),
            ],
            ..hls_file(&format!("http://{a}/start"))
        };
        albums.insert(ID.into(), vec![track]).unwrap();

        assert_eq!(fetch(&albums, 0, None).await.0, StatusCode::OK);
        assert_eq!(part(&albums, 0, 0, None).await.0, StatusCode::OK);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert!(!seen[0].contains_key(header::COOKIE));
        assert!(!seen[0].contains_key(header::AUTHORIZATION));
    }

    #[tokio::test]
    async fn refuses_playlists_it_cannot_serve() {
        let big = format!("#EXTM3U\n#EXT-X-ENDLIST\n#{}\n", "x".repeat(1_048_577));
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n".to_string();
        let live = "#EXTM3U\n#EXTINF:1,\ns.ts\n".to_string();
        let addr = spawn(
            Router::new()
                .route("/big", playlist_route(big))
                .route("/master", playlist_route(master))
                .route("/live", playlist_route(live))
                .route("/gone", get(|| async { StatusCode::NOT_FOUND })),
        )
        .await;
        let albums = local();
        albums
            .insert(
                ID.into(),
                ["big", "master", "live", "gone"]
                    .iter()
                    .map(|p| hls_file(&format!("http://{addr}/{p}")))
                    .collect(),
            )
            .unwrap();

        for index in 0..4 {
            assert_eq!(
                fetch(&albums, index, None).await.0,
                StatusCode::BAD_GATEWAY,
                "{index}"
            );
        }
    }

    #[test]
    fn insert_accepts_the_hls_type() {
        let albums = local();
        assert!(
            albums
                .insert(ID.into(), vec![hls_file("http://x/p.m3u8")])
                .is_ok()
        );
        let wrong_case = HttpFile {
            mime: "Application/Vnd.Apple.MpegURL".into(),
            ..file("http://x/p.m3u8")
        };
        assert!(albums.insert(ID.into(), vec![wrong_case]).is_err());
    }
}
