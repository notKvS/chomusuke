// Milestone 1's proof that rqbit works on the device, fully offline: one session seeds a generated tone, a second
// session downloads it straight from the first over 127.0.0.1. No DHT, trackers, local discovery or UPnP, so
// nothing leaves the device.
use std::{net::Ipv4Addr, path::Path, sync::Arc};

use anyhow::Context;
use librqbit::{
    AddTorrent, AddTorrentOptions, CreateTorrentOptions, ListenerOptions, ManagedTorrent, Session,
    SessionOptions,
};

pub const TONE_SECONDS: u32 = 30;
const SAMPLE_RATE: u32 = 22_050;
/// Small pieces, so a 1.3 MB file still arrives in many pieces and seeking really waits for the ones it needs.
const PIECE_LENGTH: u32 = 16 * 1024;

/// A mono 16-bit PCM WAV of a 440 Hz tone: playable by any webview without an asset in the app.
pub fn tone_wav(seconds: u32) -> Vec<u8> {
    let samples = SAMPLE_RATE * seconds;
    let data_len = samples * 2;
    let mut wav = Vec::with_capacity(44 + data_len as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes()); // bytes per second
    wav.extend_from_slice(&2u16.to_le_bytes()); // bytes per frame
    wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    for i in 0..samples {
        let t = i as f32 / SAMPLE_RATE as f32;
        let sample = (t * 440.0 * std::f32::consts::TAU).sin() * 0.3 * i16::MAX as f32;
        wav.extend_from_slice(&(sample as i16).to_le_bytes());
    }
    wav
}

fn offline(listen: Option<ListenerOptions>) -> SessionOptions {
    SessionOptions {
        dht: None,
        disable_trackers: true,
        disable_local_service_discovery: true,
        persistence: None,
        listen,
        ..Default::default()
    }
}

/// The two sessions must stay alive for as long as the track is streamed.
pub struct SelfTest {
    pub torrent: Arc<ManagedTorrent>,
    _seeder: Arc<Session>,
    _leecher: Arc<Session>,
}

pub async fn start(dir: &Path) -> anyhow::Result<SelfTest> {
    let seed_dir = dir.join("seed");
    let fetch_dir = dir.join("fetch");
    std::fs::create_dir_all(&seed_dir)?;
    std::fs::create_dir_all(&fetch_dir)?;
    let file = seed_dir.join("tone.wav");
    std::fs::write(&file, tone_wav(TONE_SECONDS))?;

    let listen = ListenerOptions {
        listen_addr: (Ipv4Addr::LOCALHOST, 0).into(),
        ..Default::default()
    };
    let seeder = Session::new_with_opts(seed_dir, offline(Some(listen))).await?;
    let options = CreateTorrentOptions {
        name: None,
        trackers: vec![],
        piece_length: Some(PIECE_LENGTH),
    };
    let (created, seeded) = seeder.create_and_serve_torrent(&file, options).await?;
    seeded.wait_until_initialized().await?;
    let seeder_addr = seeder
        .listen_addr()
        .context("the seeding session isn't listening")?;

    let leecher = Session::new_with_opts(fetch_dir.clone(), offline(None)).await?;
    let fetch = AddTorrentOptions {
        initial_peers: Some(vec![seeder_addr]),
        output_folder: Some(
            fetch_dir
                .to_str()
                .context("app folder isn't UTF-8")?
                .to_owned(),
        ),
        overwrite: true,
        ..Default::default()
    };
    let torrent = leecher
        .add_torrent(AddTorrent::from_bytes(created.as_bytes()?), Some(fetch))
        .await?
        .into_handle()
        .context("the torrent was only listed, not added")?;
    torrent.wait_until_initialized().await?;

    Ok(SelfTest {
        torrent,
        _seeder: seeder,
        _leecher: leecher,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tone_is_a_wav_of_the_right_length() {
        let wav = tone_wav(2);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(wav.len(), 44 + (SAMPLE_RATE * 2 * 2) as usize);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_seeded_tone_streams_back_with_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let test = start(dir.path()).await.unwrap();
        let base = crate::stream::start(test.torrent.clone()).await.unwrap();
        let url = format!("{base}/0");
        let wav = tone_wav(TONE_SECONDS);
        let client = reqwest::Client::new();

        // A seek into the middle first, then the start, then the tail: pieces are asked for out of order.
        for (start, end) in [
            (600_000, 700_000),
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

        let wrong_token = base.rsplit_once('/').unwrap().0.to_owned() + "/nottoken/0";
        assert_eq!(client.get(&wrong_token).send().await.unwrap().status(), 404);
    }
}
