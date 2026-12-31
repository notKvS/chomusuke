// The phone's torrent engine: one rqbit session whose torrents the stream server reads from. As on the desktop, nothing
// downloads until it is streamed, and nothing is uploaded.
use std::{net::SocketAddr, path::Path, str::FromStr, sync::Arc, time::Duration};

use anyhow::Context;
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, Magnet, ManagedTorrent, Session, dht::Id20,
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};

use crate::http_source::{HttpAlbums, HttpFile, OnPending, Policy};

/// Same table as `MEDIA_TYPES` in src/core/torrent-album.ts: the files that are served.
pub const MEDIA_TYPES: [(&str, &str); 12] = [
    ("mp3", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("aac", "audio/aac"),
    ("ogg", "audio/ogg"),
    ("oga", "audio/ogg"),
    ("opus", "audio/ogg"),
    ("flac", "audio/flac"),
    ("wav", "audio/wav"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("png", "image/png"),
    ("webp", "image/webp"),
];

const METADATA_TIMEOUT: Duration = Duration::from_secs(90);

/// Same extension rule as the core's `extensionOf`.
pub fn media_type(path: &str) -> Option<&'static str> {
    let extension = path.rsplit('.').next()?.to_ascii_lowercase();
    MEDIA_TYPES
        .iter()
        .find(|(known, _)| *known == extension)
        .map(|(_, mime)| *mime)
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum AddSource {
    Magnet { magnet: String },
    Torrent { torrent: Vec<u8> },
}

/// The page turns the kind into the desktop's message (mobile/ui/torrents.ts).
#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "camelCase")]
pub enum AddError {
    NoPeers,
    UnsafePaths(String),
    Invalid(String),
}

impl AddError {
    fn from_engine(e: anyhow::Error) -> AddError {
        // rqbit rejects these itself when it validates the metadata, before the core's own path check sees the files.
        let unsafe_paths = e.chain().any(|cause| {
            matches!(
                cause.downcast_ref::<librqbit_core::Error>(),
                Some(
                    librqbit_core::Error::BadTorrentPathTraversal
                        | librqbit_core::Error::BadTorrentSeparatorInName
                )
            )
        });
        let detail = format!("{e:#}");
        if unsafe_paths {
            AddError::UnsafePaths(detail)
        } else {
            AddError::Invalid(detail)
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentMeta {
    pub info_hash: String,
    pub name: String,
    pub piece_length: u32,
    pub files: Vec<TorrentFile>,
    pub magnet: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFile {
    pub path: String,
    pub length: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentStats {
    pub info_hash: String,
    pub num_peers: u32,
    /// Bytes per second.
    pub download_speed: u64,
    /// Bytes per second.
    pub upload_speed: u64,
    pub uploaded: u64,
}

pub struct Engine {
    session: Arc<Session>,
    media_base: String,
    http_base: String,
    http_albums: Arc<HttpAlbums>,
    /// Peers every torrent starts with, on top of the DHT and trackers: the fixture seeder in fixture builds.
    initial_peers: Vec<SocketAddr>,
    #[cfg(feature = "fixture")]
    fixture: crate::fixture::Fixture,
}

impl Engine {
    /// Starts the session in `dir`, emptied first: nothing is kept between launches.
    pub async fn start(dir: &Path) -> anyhow::Result<Engine> {
        let _ = std::fs::remove_dir_all(dir);
        let downloads = dir.join("downloads");
        std::fs::create_dir_all(&downloads)?;

        #[cfg(feature = "fixture")]
        let fixture = crate::fixture::start(&dir.join("fixture")).await?;
        #[cfg(feature = "fixture")]
        let (mut options, initial_peers) = (crate::fixture::offline(None), vec![fixture.peer]);
        #[cfg(not(feature = "fixture"))]
        let (mut options, initial_peers) = (online(), Vec::new());
        options.disable_upload = true;

        let session = Session::new_with_opts(downloads, options).await?;
        let http_albums = Arc::new(HttpAlbums::new(Policy::Public));
        let bases = crate::stream::start(session.clone(), http_albums.clone()).await?;
        Ok(Engine {
            session,
            media_base: bases.media,
            http_base: bases.http,
            http_albums,
            initial_peers,
            #[cfg(feature = "fixture")]
            fixture,
        })
    }

    /// `http://127.0.0.1:<port>/media/<token>`: append `/<info hash>/<file index>`.
    pub fn media_base(&self) -> &str {
        &self.media_base
    }

    /// `http://127.0.0.1:<port>/http/<token>`: append `/<album id>/<file index>`.
    pub fn http_base(&self) -> &str {
        &self.http_base
    }

    /// Opens an http album: its files are fetched from the plugin's URLs when the player asks for them.
    pub fn http_album(&self, id: String, files: Vec<HttpFile>) -> Result<(), String> {
        self.http_albums.insert(id, files)
    }

    /// The link of an http track that came without one, found by its plugin (`None`: it couldn't be).
    pub fn http_track(&self, id: &str, index: usize, file: Option<HttpFile>) -> Result<(), String> {
        self.http_albums.resolve(id, index, file)
    }

    /// Called when the player asks for an http track without its link, so the page looks it up.
    pub fn on_http_pending(&self, on_pending: OnPending) {
        self.http_albums.set_on_pending(on_pending);
    }

    #[cfg(feature = "fixture")]
    pub fn fixture_magnet(&self) -> &str {
        &self.fixture.magnet
    }

    pub async fn add(&self, source: AddSource) -> Result<TorrentMeta, AddError> {
        let torrent = tokio::time::timeout(METADATA_TIMEOUT, self.find_or_add(source))
            .await
            .map_err(|_| AddError::NoPeers)?
            .map_err(AddError::from_engine)?;
        describe(&torrent).map_err(AddError::from_engine)
    }

    /// Drops a torrent the page can't build an album from, with whatever it fetched. An unknown hash is already gone.
    pub async fn remove(&self, info_hash: &str) -> Result<(), String> {
        let Some(torrent) = find(&self.session, info_hash) else {
            return Ok(());
        };
        self.session
            .delete(torrent.id().into(), true)
            .await
            .map_err(|e| format!("{e:#}"))
    }

    async fn find_or_add(&self, source: AddSource) -> anyhow::Result<Arc<ManagedTorrent>> {
        let add = match source {
            AddSource::Magnet { magnet } => {
                // A magnet already added must not wait for its metadata from peers again.
                let known = Magnet::parse(&magnet)
                    .ok()
                    .and_then(|m| m.as_id20())
                    .and_then(|hash| self.session.get(hash.into()));
                if let Some(torrent) = known {
                    return Ok(torrent);
                }
                AddTorrent::from_url(magnet)
            }
            AddSource::Torrent { torrent } => AddTorrent::from_bytes(torrent),
        };

        // List first for the info hash, which names the sub-folder, then add.
        let listing = self
            .session
            .add_torrent(
                add,
                Some(AddTorrentOptions {
                    list_only: true,
                    initial_peers: Some(self.initial_peers.clone()),
                    ..Default::default()
                }),
            )
            .await?;
        let AddTorrentResponse::ListOnly(listing) = listing else {
            anyhow::bail!("the torrent was added instead of listed");
        };
        let mut initial_peers = self.initial_peers.clone();
        initial_peers.extend(listing.seen_peers);
        let options = AddTorrentOptions {
            // Nothing selected: rqbit still streams unselected files, fetching only the pieces a stream reads.
            only_files: Some(Vec::new()),
            initial_peers: Some(initial_peers),
            // Two torrents may share a name; a folder per info hash keeps their files apart.
            sub_folder: Some(listing.info_hash.as_string()),
            ..Default::default()
        };
        self.session
            .add_torrent(AddTorrent::from_bytes(listing.torrent_bytes), Some(options))
            .await?
            .into_handle()
            .context("the torrent was only listed, not added")
    }

    pub fn stats(&self) -> Vec<TorrentStats> {
        self.session.with_torrents(|torrents| {
            torrents
                .map(|(_, torrent)| {
                    let stats = torrent.stats();
                    let live = stats.live.as_ref();
                    TorrentStats {
                        info_hash: torrent.info_hash().as_string(),
                        num_peers: live.map_or(0, |l| l.snapshot.peer_stats.live),
                        download_speed: live.map_or(0, |l| l.download_speed.as_bytes()),
                        upload_speed: live.map_or(0, |l| l.upload_speed.as_bytes()),
                        uploaded: stats.uploaded_bytes,
                    }
                })
                .collect()
        })
    }
}

#[cfg(not(feature = "fixture"))]
fn online() -> librqbit::SessionOptions {
    librqbit::SessionOptions {
        dht: Some(librqbit::DhtSessionConfig {
            persistence: None,
            ..Default::default()
        }),
        persistence: None,
        listen: Some(librqbit::ListenerOptions {
            enable_upnp_port_forwarding: false,
            ..Default::default()
        }),
        ..Default::default()
    }
}

/// Looks a torrent up by its info hash as it appears in media URLs.
pub fn find(session: &Session, info_hash: &str) -> Option<Arc<ManagedTorrent>> {
    let hash = Id20::from_str(info_hash).ok()?;
    session.get(hash.into())
}

/// The metadata the core builds an album from. Paths start with the torrent's name in multi-file torrents, as they
/// do on the desktop, so a song gets the same key on both.
fn describe(torrent: &ManagedTorrent) -> anyhow::Result<TorrentMeta> {
    let info_hash = torrent.info_hash().as_string();
    let name = torrent.name().unwrap_or_else(|| info_hash.clone());
    let trackers: Vec<String> = torrent
        .shared()
        .trackers
        .iter()
        .map(|t| t.to_string())
        .collect();
    torrent.with_metadata(|meta| {
        let single_file = meta.info.info().files.is_none();
        let files = meta
            .info
            .iter_file_details()
            .map(|f| {
                let relative = f.filename.to_vec().join("/");
                TorrentFile {
                    path: if single_file {
                        relative
                    } else {
                        format!("{name}/{relative}")
                    },
                    length: f.len,
                }
            })
            .collect();
        TorrentMeta {
            magnet: magnet_link(&info_hash, &name, &trackers),
            info_hash: info_hash.clone(),
            name: name.clone(),
            piece_length: meta.info.info().piece_length,
            files,
        }
    })
}

pub fn magnet_link(info_hash: &str, name: &str, trackers: &[String]) -> String {
    let mut trackers = trackers.to_vec();
    trackers.sort_unstable();
    let mut link = format!(
        "magnet:?xt=urn:btih:{info_hash}&dn={}",
        utf8_percent_encode(name, NON_ALPHANUMERIC)
    );
    for tracker in trackers {
        link.push_str(&format!(
            "&tr={}",
            utf8_percent_encode(&tracker, NON_ALPHANUMERIC)
        ));
    }
    link
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_types_come_from_the_extension() {
        assert_eq!(media_type("Album/01 Song.FLAC"), Some("audio/flac"));
        assert_eq!(media_type("Album/cover.jpg"), Some("image/jpeg"));
        assert_eq!(media_type("Album/notes.txt"), None);
        assert_eq!(media_type("Album.mp3/notes"), None);
    }

    #[test]
    fn rqbit_path_checks_are_unsafe_paths_and_the_rest_invalid() {
        let traversal =
            anyhow::Error::from(librqbit_core::Error::BadTorrentPathTraversal).context("adding");
        assert!(matches!(
            AddError::from_engine(traversal),
            AddError::UnsafePaths(_)
        ));
        let separator = anyhow::Error::from(librqbit_core::Error::BadTorrentSeparatorInName);
        assert!(matches!(
            AddError::from_engine(separator),
            AddError::UnsafePaths(_)
        ));
        let other = anyhow::Error::from(librqbit_core::Error::BadTorrentNoFiles);
        assert!(matches!(
            AddError::from_engine(other),
            AddError::Invalid(detail) if detail == "no files in torrent"
        ));
    }

    #[test]
    fn add_errors_reach_the_page_as_kind_and_detail() {
        let json = |e: AddError| serde_json::to_value(e).unwrap();
        assert_eq!(
            json(AddError::NoPeers),
            serde_json::json!({ "kind": "noPeers" })
        );
        assert_eq!(
            json(AddError::UnsafePaths("why".into())),
            serde_json::json!({ "kind": "unsafePaths", "detail": "why" })
        );
        assert_eq!(
            json(AddError::Invalid("why".into())),
            serde_json::json!({ "kind": "invalid", "detail": "why" })
        );
    }
}

#[cfg(all(test, feature = "fixture"))]
mod fixture_tests {
    use super::*;
    use crate::fixture::{TONE_SECONDS, tone_wav};

    async fn engine_with_fixture_album(dir: &Path) -> (Engine, TorrentMeta) {
        let engine = Engine::start(&dir.join("torrents")).await.unwrap();
        let magnet = engine.fixture_magnet().to_owned();
        let meta = engine.add(AddSource::Magnet { magnet }).await.unwrap();
        (engine, meta)
    }

    fn index_of(meta: &TorrentMeta, path: &str) -> usize {
        meta.files.iter().position(|f| f.path == path).unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_seeded_album_streams_back_with_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let (engine, meta) = engine_with_fixture_album(dir.path()).await;

        let mut paths: Vec<&str> = meta.files.iter().map(|f| f.path.as_str()).collect();
        paths.sort_unstable();
        assert_eq!(
            paths,
            [
                "Chomusuke Fixture/01 - Low Tone.wav",
                "Chomusuke Fixture/02 - Mid Tone.wav",
                "Chomusuke Fixture/03 - High Tone.wav",
                "Chomusuke Fixture/notes.txt",
            ]
        );
        assert_eq!(meta.name, "Chomusuke Fixture");
        assert_eq!(meta.piece_length, 16 * 1024);

        let mid = index_of(&meta, "Chomusuke Fixture/02 - Mid Tone.wav");
        let url = format!("{}/{}/{mid}", engine.media_base(), meta.info_hash);
        let wav = tone_wav(440.0, TONE_SECONDS);
        assert_eq!(meta.files[mid].length, wav.len() as u64);
        let client = reqwest::Client::new();

        // A seek into the middle first, then the start, then the tail: pieces are asked for out of order.
        for (start, end) in [
            (300_000, 400_000),
            (0, 65_535),
            (wav.len() - 1000, wav.len() - 1),
        ] {
            let res = client
                .get(&url)
                .header("Range", format!("bytes={start}-{end}"))
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), 206, "range {start}-{end}");
            assert_eq!(
                &res.bytes().await.unwrap()[..],
                &wav[start..=end],
                "range {start}-{end}"
            );
        }
        let full = client.get(&url).send().await.unwrap();
        assert_eq!(full.status(), 200);
        assert_eq!(&full.bytes().await.unwrap()[..], &wav[..]);

        let notes = index_of(&meta, "Chomusuke Fixture/notes.txt");
        let notes_url = format!("{}/{}/{notes}", engine.media_base(), meta.info_hash);
        assert_eq!(client.get(&notes_url).send().await.unwrap().status(), 404);

        let (origin, _token) = engine.media_base().rsplit_once('/').unwrap();
        let wrong_token = format!("{origin}/nottoken/{}/{mid}", meta.info_hash);
        assert_eq!(client.get(&wrong_token).send().await.unwrap().status(), 404);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn only_what_is_streamed_is_downloaded() {
        let dir = tempfile::tempdir().unwrap();
        let (engine, meta) = engine_with_fixture_album(dir.path()).await;
        let torrent = find(&engine.session, &meta.info_hash).unwrap();
        assert_eq!(torrent.only_files(), Some(vec![]));

        // Time for the seeder to send anything an eager download would have asked for.
        tokio::time::sleep(Duration::from_secs(2)).await;
        let downloaded = torrent.stats().file_progress;
        assert_eq!(downloaded.iter().sum::<u64>(), 0, "{downloaded:?}");

        let mid = index_of(&meta, "Chomusuke Fixture/02 - Mid Tone.wav");
        let url = format!("{}/{}/{mid}", engine.media_base(), meta.info_hash);
        let res = reqwest::Client::new()
            .get(&url)
            .header("Range", "bytes=0-65535")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 206);
        assert_eq!(
            &res.bytes().await.unwrap()[..],
            &tone_wav(440.0, TONE_SECONDS)[..65_536]
        );

        let downloaded = torrent.stats().file_progress;
        assert!(downloaded[mid] >= 65_536, "{downloaded:?}");
        for (index, file) in meta.files.iter().enumerate().filter(|(i, _)| *i != mid) {
            // At most the piece a neighbour shares with the streamed track.
            assert!(
                downloaded[index] <= u64::from(meta.piece_length),
                "{}: {downloaded:?}",
                file.path
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_removed_torrent_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let (engine, meta) = engine_with_fixture_album(dir.path()).await;

        let mid = index_of(&meta, "Chomusuke Fixture/02 - Mid Tone.wav");
        engine.remove(&meta.info_hash).await.unwrap();

        assert!(engine.stats().is_empty());
        let url = format!("{}/{}/{mid}", engine.media_base(), meta.info_hash);
        let res = reqwest::Client::new().get(&url).send().await.unwrap();
        assert_eq!(res.status(), 404);
        // Removing twice, as two pages loading the same bad torrent would, is not an error.
        engine.remove(&meta.info_hash).await.unwrap();
    }

    /// A .torrent whose one file is `Album/../escape.mp3`, written by hand: no tool makes one.
    fn traversal_torrent() -> Vec<u8> {
        let mut torrent = b"d4:infod5:filesld6:lengthi1e4:pathl2:..10:escape.mp3eee4:name5:Album12:piece lengthi16384e6:pieces20:".to_vec();
        torrent.extend_from_slice(&[0; 20]);
        torrent.extend_from_slice(b"ee");
        torrent
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn bad_torrents_are_told_apart_and_not_added() {
        let dir = tempfile::tempdir().unwrap();
        let engine = Engine::start(&dir.path().join("torrents")).await.unwrap();

        let traversal = engine
            .add(AddSource::Torrent {
                torrent: traversal_torrent(),
            })
            .await
            .err();
        assert!(
            matches!(traversal, Some(AddError::UnsafePaths(_))),
            "{traversal:?}"
        );
        let garbage = engine
            .add(AddSource::Torrent {
                torrent: b"not a torrent".to_vec(),
            })
            .await
            .err();
        assert!(matches!(garbage, Some(AddError::Invalid(_))), "{garbage:?}");
        assert!(engine.stats().is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn adding_the_same_magnet_twice_returns_one_torrent() {
        let dir = tempfile::tempdir().unwrap();
        let (engine, first) = engine_with_fixture_album(dir.path()).await;
        let magnet = engine.fixture_magnet().to_owned();
        let second = engine.add(AddSource::Magnet { magnet }).await.unwrap();

        assert_eq!(second.info_hash, first.info_hash);
        assert_eq!(second.magnet, first.magnet);
        let stats = engine.stats();
        assert_eq!(stats.len(), 1);
        assert_eq!(stats[0].info_hash, first.info_hash);
    }
}
