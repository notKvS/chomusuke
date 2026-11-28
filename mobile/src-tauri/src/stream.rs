// The phone's counterpart of the desktop stream server (src/main/stream-server.ts): the webview's <audio> reads
// torrent files from it over 127.0.0.1, with Range requests for seeking. A per-launch token in every URL and a Host
// check (against DNS rebinding) keep other apps and web pages out.
use std::{io::SeekFrom, net::Ipv4Addr, sync::Arc};

use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use librqbit::ManagedTorrent;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use crate::range::{Requested, parse_range};

struct Server {
    torrent: Arc<ManagedTorrent>,
    token: String,
    host: String,
}

/// Starts serving `torrent`'s files and returns the base URL, `http://127.0.0.1:<port>/media/<token>`: append
/// `/<file index>`.
pub async fn start(torrent: Arc<ManagedTorrent>) -> anyhow::Result<String> {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let host = listener.local_addr()?.to_string();
    let token = new_token()?;
    let base = format!("http://{host}/media/{token}");
    let server = Arc::new(Server {
        torrent,
        token,
        host,
    });
    let app = Router::new()
        .route("/media/{token}/{index}", get(serve))
        .with_state(server);
    tokio::spawn(async move { axum::serve(listener, app).await });
    Ok(base)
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

fn mime_for(name: &str) -> &'static str {
    match name
        .rsplit('.')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("wav") => "audio/wav",
        Some("flac") => "audio/flac",
        Some("mp3") => "audio/mpeg",
        Some("m4a") | Some("mp4") => "audio/mp4",
        Some("ogg") | Some("oga") => "audio/ogg",
        Some("opus") => "audio/opus",
        _ => "application/octet-stream",
    }
}

async fn serve(
    State(server): State<Arc<Server>>,
    Path((token, index)): Path<(String, usize)>,
    headers: HeaderMap,
) -> Response {
    let mut res = respond(&server, &token, index, &headers).await;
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

async fn respond(server: &Server, token: &str, index: usize, headers: &HeaderMap) -> Response {
    if headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(server.host.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !same(token, &server.token) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Ok(Some(name)) = server.torrent.with_metadata(|meta| {
        meta.file_infos
            .get(index)
            .map(|f| f.relative_filename.to_string_lossy().into_owned())
    }) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(mut file) = server.torrent.clone().stream(index).await else {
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
        .header(header::CONTENT_TYPE, mime_for(&name))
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

    #[test]
    fn tokens_are_compared_whole() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "abcd"));
    }

    #[test]
    fn audio_types_come_from_the_extension() {
        assert_eq!(mime_for("Album/01 Song.FLAC"), "audio/flac");
        assert_eq!(mime_for("tone.wav"), "audio/wav");
        assert_eq!(mime_for("cover.jpg"), "application/octet-stream");
    }
}
