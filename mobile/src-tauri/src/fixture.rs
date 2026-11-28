// A generated album seeded by a second session inside the app, so the whole torrent path can be tested fully offline:
// the engine downloads it straight from this seeder over 127.0.0.1. No DHT, trackers, local discovery or UPnP, so
// nothing leaves the device.
use std::{
    net::{Ipv4Addr, SocketAddr},
    path::Path,
    sync::Arc,
};

use anyhow::Context;
use librqbit::{CreateTorrentOptions, ListenerOptions, Session, SessionOptions};

pub const TONE_SECONDS: u32 = 20;
const SAMPLE_RATE: u32 = 22_050;
const ALBUM: &str = "Chomusuke Fixture";
const TRACKS: [(&str, f32); 3] = [
    ("01 - Low Tone.wav", 220.0),
    ("02 - Mid Tone.wav", 440.0),
    ("03 - High Tone.wav", 880.0),
];
/// Small pieces, so an 880 KB track still arrives in many pieces and seeking really waits for the ones it needs.
const PIECE_LENGTH: u32 = 16 * 1024;

/// A mono 16-bit PCM WAV of a sine tone: playable by any player without an asset in the app.
pub fn tone_wav(frequency: f32, seconds: u32) -> Vec<u8> {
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
        let sample = (t * frequency * std::f32::consts::TAU).sin() * 0.3 * i16::MAX as f32;
        wav.extend_from_slice(&(sample as i16).to_le_bytes());
    }
    wav
}

pub fn offline(listen: Option<ListenerOptions>) -> SessionOptions {
    SessionOptions {
        dht: None,
        disable_trackers: true,
        disable_local_service_discovery: true,
        persistence: None,
        listen,
        ..Default::default()
    }
}

/// The seeding session must stay alive for as long as the album is downloaded or streamed.
pub struct Fixture {
    pub magnet: String,
    pub peer: SocketAddr,
    _seeder: Arc<Session>,
}

pub async fn start(dir: &Path) -> anyhow::Result<Fixture> {
    let album = dir.join(ALBUM);
    std::fs::create_dir_all(&album)?;
    for (name, frequency) in TRACKS {
        std::fs::write(album.join(name), tone_wav(frequency, TONE_SECONDS))?;
    }
    // Not media: the engine must neither download nor serve it.
    std::fs::write(
        album.join("notes.txt"),
        "Generated tones for offline tests.\n",
    )?;

    let listen = ListenerOptions {
        listen_addr: (Ipv4Addr::LOCALHOST, 0).into(),
        ..Default::default()
    };
    let seeder = Session::new_with_opts(dir.to_owned(), offline(Some(listen))).await?;
    let options = CreateTorrentOptions {
        name: None,
        trackers: vec![],
        piece_length: Some(PIECE_LENGTH),
    };
    let (created, seeded) = seeder.create_and_serve_torrent(&album, options).await?;
    seeded.wait_until_initialized().await?;
    let peer = seeder
        .listen_addr()
        .context("the seeding session isn't listening")?;

    Ok(Fixture {
        magnet: crate::engine::magnet_link(&created.info_hash().as_string(), ALBUM, &[]),
        peer,
        _seeder: seeder,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tone_is_a_wav_of_the_right_length() {
        let wav = tone_wav(440.0, 2);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(wav.len(), 44 + (SAMPLE_RATE * 2 * 2) as usize);
    }
}
