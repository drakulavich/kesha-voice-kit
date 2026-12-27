//! Decoded 16 kHz mono audio, read by range so a long file need not be in memory.

use std::borrow::Cow;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::Path;

use anyhow::{Context, Result};

use crate::audio::{decode_resampled, TARGET_SAMPLE_RATE};
use crate::debug::stage;
use crate::dtrace;

const SPILL_SAMPLES: usize = 2 * 60 * TARGET_SAMPLE_RATE as usize;
const SAMPLE_BYTES: usize = size_of::<f32>();

pub trait Samples {
    fn len(&self) -> usize;
    fn read(&self, range: Range<usize>) -> Result<Cow<'_, [f32]>>;
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl<T: AsRef<[f32]> + ?Sized> Samples for T {
    fn len(&self) -> usize {
        self.as_ref().len()
    }

    fn read(&self, range: Range<usize>) -> Result<Cow<'_, [f32]>> {
        Ok(Cow::Borrowed(&self.as_ref()[range]))
    }
}

/// A decoded file: past two minutes all but its end is in an unlinked temporary file.
#[derive(Default)]
pub struct Recording {
    file: Option<File>,
    in_file: usize,
    /// What follows the `in_file` samples; the rest of the audio once the disk refuses a write.
    in_memory: Vec<f32>,
}

impl Recording {
    pub fn load(path: &Path) -> Result<Self> {
        stage("audio", || {
            let mut recording = Self::default();
            let mut spills = true;
            decode_resampled(path, |piece| {
                recording.in_memory.extend(piece);
                if spills && recording.in_memory.len() >= SPILL_SAMPLES {
                    if let Err(e) = recording.spill() {
                        dtrace!("audio::spill_failed kept in memory: {e}");
                        spills = false;
                    }
                }
                Ok(())
            })?;
            Ok(recording)
        })
    }

    fn spill(&mut self) -> std::io::Result<()> {
        let mut file = match self.file.take() {
            Some(file) => file,
            None => unnamed(tempfile::tempfile()?)?,
        };
        let bytes: Vec<u8> = self
            .in_memory
            .iter()
            .flat_map(|s| s.to_ne_bytes())
            .collect();
        let written = file.write_all(&bytes);
        self.file = Some(file);
        written?;
        self.in_file += self.in_memory.len();
        self.in_memory.clear();
        Ok(())
    }
}

/// `tempfile` hands over a file it could not unlink all the same, and audio must not stay on disk under a name.
fn unnamed(file: File) -> std::io::Result<File> {
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(&file.metadata()?) > 0 {
        return Err(std::io::Error::other("the temporary file kept its name"));
    }
    Ok(file)
}

impl Samples for Recording {
    fn len(&self) -> usize {
        self.in_file + self.in_memory.len()
    }

    fn read(&self, range: Range<usize>) -> Result<Cow<'_, [f32]>> {
        let tail = range.start.max(self.in_file) - self.in_file
            ..range.end.max(self.in_file) - self.in_file;
        let Some(mut file) = self.file.as_ref().filter(|_| range.start < self.in_file) else {
            return Ok(Cow::Borrowed(&self.in_memory[tail]));
        };
        let mut samples = Vec::with_capacity(range.len());
        let mut left = (range.end.min(self.in_file) - range.start) * SAMPLE_BYTES;
        let mut block = [0_u8; 64 * 1024];
        file.seek(SeekFrom::Start((range.start * SAMPLE_BYTES) as u64))
            .context("reading decoded audio back failed")?;
        while left > 0 {
            let part = &mut block[..left.min(64 * 1024)];
            file.read_exact(part)
                .context("reading decoded audio back failed")?;
            let (whole, _) = part.as_chunks::<SAMPLE_BYTES>();
            samples.extend(whole.iter().map(|b| f32::from_ne_bytes(*b)));
            left -= part.len();
        }
        samples.extend_from_slice(&self.in_memory[tail]);
        Ok(Cow::Owned(samples))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::test_env;

    const SECONDS: usize = 5 * 60 + 1;

    /// Every sample is its own index, so a misplaced one shows; 24 bits keep them exact.
    fn five_minutes(dir: &Path) -> (std::path::PathBuf, Vec<f32>) {
        let path = dir.join("five-minutes.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 24,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&path, spec).unwrap();
        for i in 0..SECONDS * 16_000 {
            w.write_sample(i as i32).unwrap();
        }
        w.finalize().unwrap();
        let expected = (0..SECONDS * 16_000)
            .map(|i| i as f32 / 8_388_608.0)
            .collect();
        (path, expected)
    }

    fn assert_reads_like(recording: &Recording, expected: &[f32]) {
        let minute = 60 * 16_000;
        assert_eq!(recording.len(), expected.len());
        for range in [
            0..expected.len(),
            0..16_000,
            minute + 1..minute + 30_000,
            4 * minute - 3..4 * minute + 5_000,
            5 * minute..expected.len(),
            7..7,
        ] {
            let read = recording.read(range.clone()).unwrap();
            assert!(read[..] == expected[range.clone()], "{range:?}");
        }
    }

    #[test]
    fn a_long_file_is_read_back_whole_with_at_most_two_minutes_in_memory() {
        let dir = tempfile::tempdir().unwrap();
        let (path, expected) = five_minutes(dir.path());
        let recording = Recording::load(&path).unwrap();
        let held = recording.in_memory.len();
        assert!(held < 2 * 60 * 16_000, "{held} samples in memory");
        assert_reads_like(&recording, &expected);
    }

    #[test]
    #[cfg(unix)]
    fn a_temporary_file_that_kept_its_name_gets_no_audio() {
        let named = tempfile::NamedTempFile::new().unwrap();
        assert!(unnamed(named.reopen().unwrap()).is_err());
        assert!(unnamed(tempfile::tempfile().unwrap()).is_ok());
    }

    #[test]
    fn audio_the_disk_refuses_half_way_is_read_from_memory() {
        let mut named = tempfile::NamedTempFile::new().unwrap();
        let mut recording = Recording {
            file: Some(named.reopen().unwrap()),
            in_file: 0,
            in_memory: vec![1.0, 2.0, 3.0],
        };
        recording.spill().unwrap();
        named.seek(SeekFrom::End(0)).unwrap();
        named.write_all(b"half a sample").unwrap();
        recording.file = Some(File::open(named.path()).unwrap());
        recording.in_memory = vec![4.0, 5.0];

        assert!(recording.spill().is_err());

        assert_eq!(recording.len(), 5);
        assert_eq!(recording.read(0..5).unwrap()[..], [1.0, 2.0, 3.0, 4.0, 5.0]);
        assert_eq!(recording.read(2..4).unwrap()[..], [3.0, 4.0]);
    }

    #[test]
    #[cfg(unix)]
    fn a_long_file_stays_in_memory_without_a_temporary_directory() {
        let dir = tempfile::tempdir().unwrap();
        let (path, expected) = five_minutes(dir.path());
        let lock = test_env::lock();
        let _tmp = test_env::EnvGuard::set(&lock, "TMPDIR", "/nonexistent");
        let recording = Recording::load(&path).unwrap();
        assert_eq!(recording.in_file, 0);
        assert_reads_like(&recording, &expected);
    }
}
