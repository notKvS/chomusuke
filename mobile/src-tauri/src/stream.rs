// The phone's counterpart of the desktop stream server (src/main/stream-server.ts): the native player reads torrent
// files (`/media/...`) and plugin audio (`/http/...`, see http_source.rs) from it over 127.0.0.1, with Range requests
// for seeking. A per-launch token in every URL and a Host check (against DNS rebinding) keep other apps and web pages
// out.
use std::{io::SeekFrom, net::Ipv4Addr, sync::Arc};

use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use librqbit::Session;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use crate::{
    engine::{find, media_type},
    http_source::HttpAlbums,
    range::{Requested, parse_range},
};

struct Server {
    session: Arc<Session>,
    albums: Arc<HttpAlbums>,
    token: String,
    host: String,
}

/// The two URL prefixes the player is given.
pub struct Bases {
    /// `http://127.0.0.1:<port>/media/<token>`: append `/<info hash>/<file index>`.
    pub media: String,
    /// `http://127.0.0.1:<port>/http/<token>`: append `/<album id>/<file index>`, or `/<piece>` more for an HLS piece.
    pub http: String,
}

/// Starts serving the media files of `session`'s torrents and the http albums in `albums`.
pub async fn start(session: Arc<Session>, albums: Arc<HttpAlbums>) -> anyhow::Result<Bases> {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let host = listener.local_addr()?.to_string();
    let token = new_token()?;
    let bases = Bases {
        media: format!("http://{host}/media/{token}"),
        http: format!("http://{host}/http/{token}"),
    };
    let server = Arc::new(Server {
        session,
        albums,
        token,
        host,
    });
    let app = Router::new()
        .route("/media/{token}/{info_hash}/{index}", get(serve))
        .route("/http/{token}/{id}/{index}", get(serve_http))
        .route("/http/{token}/{id}/{index}/{part}", get(serve_http_part))
        .with_state(server);
    tokio::spawn(async move { axum::serve(listener, app).await });
    Ok(bases)
}

fn new_token() -> anyhow::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|e| anyhow::anyhow!("no randomness for the stream token: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Equal-time comparison, so the token can't be guessed byte by byte from response times.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0, |diff, (x, y)| diff | (x ^ y))
            == 0
}

async fn serve(
    State(server): State<Arc<Server>>,
    Path((token, info_hash, index)): Path<(String, String, usize)>,
    headers: HeaderMap,
) -> Response {
    harden(match denied(&server, &token, &headers) {
        Some(refusal) => refusal,
        None => respond(&server, &info_hash, index, &headers).await,
    })
}

async fn serve_http(
    State(server): State<Arc<Server>>,
    Path((token, id, index)): Path<(String, String, usize)>,
    headers: HeaderMap,
) -> Response {
    harden(match denied(&server, &token, &headers) {
        Some(refusal) => refusal,
        None => {
            let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
            // The base an HLS playlist's pieces are pointed back at.
            let base = format!("http://{}/http/{}", server.host, server.token);
            server.albums.serve(&base, &id, index, range).await
        }
    })
}

/// One piece of an HLS track's playlist.
async fn serve_http_part(
    State(server): State<Arc<Server>>,
    Path((token, id, index, part)): Path<(String, String, usize, usize)>,
    headers: HeaderMap,
) -> Response {
    harden(match denied(&server, &token, &headers) {
        Some(refusal) => refusal,
        None => {
            let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
            server.albums.serve_part(&id, index, part, range).await
        }
    })
}

/// What no response may lack, whatever it carries: nothing a server sent can be sniffed into a page or script.
fn harden(mut res: Response) -> Response {
    let h = res.headers_mut();
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// The refusal for a request that isn't from the player: a Host that isn't ours, or a wrong token.
fn denied(server: &Server, token: &str, headers: &HeaderMap) -> Option<Response> {
    if headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(server.host.as_str()) {
        return Some(StatusCode::FORBIDDEN.into_response());
    }
    if !same(token, &server.token) {
        return Some(StatusCode::NOT_FOUND.into_response());
    }
    None
}

async fn respond(server: &Server, info_hash: &str, index: usize, headers: &HeaderMap) -> Response {
    let Some(torrent) = find(&server.session, info_hash) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // Only media files are ever played or shown, so only they are served.
    let Ok(Some(mime)) = torrent.with_metadata(|meta| {
        meta.file_infos
            .get(index)
            .and_then(|f| media_type(&f.relative_filename.to_string_lossy()))
    }) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(mut file) = torrent.stream(index).await else {
        return StatusCode::BAD_GATEWAY.into_response();
    };

    let size = file.len();
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let (start, end, partial) = match parse_range(range, size) {
        Requested::Unsatisfiable => {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{size}"))],
            )
                .into_response();
        }
        Requested::Part { start, end } => (start, end, true),
        Requested::Whole => (0, size.saturating_sub(1), false),
    };
    let length = if size == 0 { 0 } else { end - start + 1 };
    if file.seek(SeekFrom::Start(start)).await.is_err() {
        return StatusCode::BAD_GATEWAY.into_response();
    }

    let mut res = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, length)
        .header(header::ACCEPT_RANGES, "bytes");
    if partial {
        res = res.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    // Seeking or skipping drops the body, and with it the torrent stream.
    res.body(Body::from_stream(ReaderStream::new(file.take(length))))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http_source::{HttpFile, Policy};

    #[test]
    fn tokens_are_compared_whole() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "abcd"));
    }

    const ID: &str = "0123456789abcdef0123456789abcdef01234567";

    /// A stream server over an idle, offline session, with one http album whose only track is `upstream`.
    async fn started(upstream: &str) -> (Bases, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let session = Session::new_with_opts(
            dir.path().to_owned(),
            librqbit::SessionOptions {
                dht: None,
                disable_trackers: true,
                disable_local_service_discovery: true,
                persistence: None,
                listen: None,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let albums = Arc::new(HttpAlbums::new(Policy::AllowLocal));
        let file = HttpFile {
            url: upstream.into(),
            headers: Vec::new(),
            mime: "audio/mpeg".into(),
        };
        albums.insert(ID.into(), vec![file]).unwrap();
        (start(session, albums).await.unwrap(), dir)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_http_route_wants_the_token_and_our_host() {
        let upstream = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let upstream_url = format!("http://{}/a.mp3", upstream.local_addr().unwrap());
        tokio::spawn(async move {
            let app = Router::new().route(
                "/a.mp3",
                get(|| async { ([(header::CONTENT_TYPE, "audio/ogg")], "song") }),
            );
            axum::serve(upstream, app).await
        });
        let (bases, _dir) = started(&upstream_url).await;
        let client = reqwest::Client::new();

        let res = client
            .get(format!("{}/{ID}/0", bases.http))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        assert_eq!(res.headers()["content-type"], "audio/ogg");
        assert_eq!(res.headers()["x-content-type-options"], "nosniff");
        assert_eq!(
            res.headers()["content-security-policy"],
            "default-src 'none'; sandbox"
        );
        assert_eq!(res.headers()["cache-control"], "no-store");
        assert_eq!(res.text().await.unwrap(), "song");

        let (origin, _) = bases.http.rsplit_once('/').unwrap();
        let wrong_token = client
            .get(format!("{origin}/nottoken/{ID}/0"))
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_token.status(), 404);
        let wrong_host = client
            .get(format!("{}/{ID}/0", bases.http))
            .header("Host", "evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_host.status(), 403);
        let unknown = client
            .get(format!("{}/{ID}/1", bases.http))
            .send()
            .await
            .unwrap();
        assert_eq!(unknown.status(), 404);
        assert_eq!(unknown.headers()["x-content-type-options"], "nosniff");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_hls_track_points_its_pieces_back_at_the_server() {
        let upstream = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let upstream_url = format!("http://{}/p.m3u8", upstream.local_addr().unwrap());
        tokio::spawn(async move {
            let playlist = "#EXTM3U\n#EXT-X-ENDLIST\n#EXTINF:1,\nseg.m4s\n";
            let app = Router::new()
                .route(
                    "/p.m3u8",
                    get(move || async move {
                        (
                            [(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")],
                            playlist,
                        )
                    }),
                )
                .route("/seg.m4s", get(|| async { "bytes" }));
            axum::serve(upstream, app).await
        });
        let (bases, _dir) = started(&upstream_url).await;
        let client = reqwest::Client::new();

        let playlist = client
            .get(format!("{}/{ID}/0", bases.http))
            .send()
            .await
            .unwrap();
        assert_eq!(playlist.status(), 200);
        assert_eq!(
            playlist.headers()["content-type"],
            "application/vnd.apple.mpegurl"
        );
        assert_eq!(playlist.headers()["x-content-type-options"], "nosniff");
        let text = playlist.text().await.unwrap();
        let piece = format!("{}/{ID}/0/0", bases.http);
        assert!(text.lines().any(|line| line == piece), "{text}");

        let res = client.get(&piece).send().await.unwrap();
        assert_eq!(res.status(), 200);
        assert_eq!(res.headers()["content-type"], "audio/mp4");
        assert_eq!(res.headers()["cache-control"], "no-store");
        assert_eq!(res.text().await.unwrap(), "bytes");

        let (origin, _) = bases.http.rsplit_once('/').unwrap();
        let wrong_token = client
            .get(format!("{origin}/nottoken/{ID}/0/0"))
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_token.status(), 404);
        let wrong_host = client
            .get(&piece)
            .header("Host", "evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_host.status(), 403);
        let unknown = client
            .get(format!("{}/{ID}/0/9", bases.http))
            .send()
            .await
            .unwrap();
        assert_eq!(unknown.status(), 404);
    }
}
