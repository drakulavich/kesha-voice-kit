//! Reads the weights Core ML maps into memory ahead of a run: macOS drops them when memory is short, and a run then reads them back one page at a time (#1904).

use std::collections::HashSet;
use std::ffi::c_void;
use std::fs::File;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};

/// The name Core ML gives a function's compiled CPU weights in its cache.
const WEIGHTS: &str = "bnns_program.bnnsir";

/// Smaller mappings are not looked up: an Engine has thousands, and the weights are hundreds of MB.
const SMALLEST: u64 = 1 << 20;

/// The weight files mapped into this process.
pub fn mapped() -> HashSet<PathBuf> {
    let mut found = HashSet::new();
    let mut address = 0;
    while let Some((start, size)) = region_at_or_after(address) {
        if size >= SMALLEST {
            // For memory without a file this is the next mapped file, so a path can come up twice.
            found.extend(mapped_file(start).filter(|path| path.ends_with(WEIGHTS)));
        }
        address = start + size;
    }
    found
}

/// The weight files mapped since `known` was taken, which now counts them too.
pub fn newly_mapped(known: &mut HashSet<PathBuf>) -> Vec<Weights> {
    let now = mapped();
    let new = now
        .difference(known)
        .filter_map(|path| Weights::open(path).ok())
        .collect();
    *known = now;
    new
}

/// A weight file with a mapping of its own, never read through: it shows which pages are in memory.
pub struct Weights {
    file: File,
    mapping: *mut c_void,
    size: usize,
}

impl Weights {
    fn open(path: &Path) -> std::io::Result<Self> {
        let file = File::open(path)?;
        let size = file.metadata()?.len() as usize;
        // SAFETY: a new read-only mapping of an open file.
        let mapping = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                size,
                libc::PROT_READ,
                libc::MAP_SHARED,
                file.as_raw_fd(),
                0,
            )
        };
        if mapping == libc::MAP_FAILED {
            return Err(std::io::Error::last_os_error());
        }
        Ok(Self {
            file,
            mapping,
            size,
        })
    }

    /// Reads the file into memory in large blocks if macOS has dropped any sampled page of it, and says whether it had.
    pub fn read_ahead(&self) -> bool {
        if self.is_in_memory() {
            return false;
        }
        let advice = libc::radvisory {
            ra_offset: 0,
            ra_count: self.size.try_into().unwrap_or(i32::MAX),
        };
        // SAFETY: the descriptor is open and the kernel only reads `advice`.
        unsafe { libc::fcntl(self.file.as_raw_fd(), libc::F_RDADVISE, &advice) };
        true
    }

    /// One page in 4 MB: asking about all of them, or advice on a file in memory, costs milliseconds a request.
    fn is_in_memory(&self) -> bool {
        (0..self.size).step_by(4 << 20).all(|offset| {
            let mut page = 0;
            let address = self.mapping.wrapping_byte_add(offset);
            // SAFETY: the byte asked about is inside the mapping, and `page` takes the one answer.
            let status = unsafe { libc::mincore(address, 1, &mut page) };
            status == 0 && page as i32 & libc::MINCORE_INCORE != 0
        })
    }
}

impl Drop for Weights {
    fn drop(&mut self) {
        // SAFETY: the mapping is ours and `size` bytes long.
        unsafe { libc::munmap(self.mapping, self.size) };
    }
}

unsafe extern "C" {
    static mach_task_self_: u32;
    fn mach_vm_region(
        task: u32,
        address: *mut u64,
        size: *mut u64,
        flavor: i32,
        info: *mut i32,
        info_count: *mut u32,
        object_name: *mut u32,
    ) -> i32;
}
const VM_REGION_BASIC_INFO_64: i32 = 9;
const VM_REGION_BASIC_INFO_COUNT_64: usize = 9;

/// Not `proc_pidinfo`: that counts the resident pages of each region, 9 ms a listing with the weights in memory.
fn region_at_or_after(address: u64) -> Option<(u64, u64)> {
    let (mut start, mut size, mut object_name) = (address, 0, 0);
    let mut info = [0; VM_REGION_BASIC_INFO_COUNT_64];
    let mut count = info.len() as u32;
    // SAFETY: the system sets it before `main` and never changes it.
    let task = unsafe { mach_task_self_ };
    // SAFETY: every pointer is to a local, and `count` is the length of `info`.
    let status = unsafe {
        mach_vm_region(
            task,
            &mut start,
            &mut size,
            VM_REGION_BASIC_INFO_64,
            info.as_mut_ptr(),
            &mut count,
            &mut object_name,
        )
    };
    (status == 0).then_some((start, size))
}

fn mapped_file(address: u64) -> Option<PathBuf> {
    let mut path = [0u8; libc::PATH_MAX as usize];
    // SAFETY: the kernel writes at most the length of `path`.
    let length = unsafe {
        libc::proc_regionfilename(
            std::process::id() as i32,
            address,
            path.as_mut_ptr().cast(),
            path.len() as u32,
        )
    };
    let path = path.get(..length as usize)?;
    Some(PathBuf::from(std::str::from_utf8(path).ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    const SIZE: usize = 32 << 20;

    /// A file of weights, mapped as Core ML maps its own.
    fn map(path: &Path) -> Weights {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![7u8; SIZE]).unwrap();
        let weights = Weights::open(path).unwrap();
        weights.file.sync_all().unwrap();
        weights
    }

    fn evict(weights: &Weights) {
        // SAFETY: the mapping is open and `size` bytes long.
        let result = unsafe { libc::msync(weights.mapping, weights.size, libc::MS_INVALIDATE) };
        assert_eq!(result, 0);
    }

    #[test]
    fn only_weights_mapped_since_the_snapshot_are_found() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        let _earlier = map(&dir.join("main/main_bnns/bnns_program.bnnsir"));
        let mut known = mapped();
        assert_eq!(known.len(), 1, "{known:?}");
        let later = dir.join("short/short_bnns/bnns_program.bnnsir");
        let _later = map(&later);
        let _another = map(&dir.join("short/short_bnns/other.bin"));
        let found: Vec<u64> = newly_mapped(&mut known)
            .iter()
            .map(|weights| weights.file.metadata().unwrap().ino())
            .collect();
        assert_eq!(found, [std::fs::metadata(later).unwrap().ino()]);
        assert!(newly_mapped(&mut known).is_empty());
    }

    fn bytes_read_from_disk() -> u64 {
        // SAFETY: integers, for which zero is a value.
        let mut usage: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
        // SAFETY: the kernel fills the struct the flavor names.
        let result = unsafe {
            libc::proc_pid_rusage(
                std::process::id() as i32,
                libc::RUSAGE_INFO_V2,
                (&raw mut usage).cast(),
            )
        };
        assert_eq!(result, 0);
        usage.ri_diskio_bytesread
    }

    #[test]
    fn dropped_weights_are_read_back_from_disk() {
        let dir = tempfile::tempdir().unwrap();
        let weights = map(&dir.path().join("bnns_program.bnnsir"));
        let read_ahead = || {
            let before = bytes_read_from_disk();
            weights.read_ahead();
            bytes_read_from_disk() - before
        };
        // A virus scanner can read the new file between the two calls, which leaves nothing to read ahead.
        let read = (0..5)
            .map(|_| {
                evict(&weights);
                read_ahead()
            })
            .max();
        assert_eq!(read, Some(SIZE as u64));
        assert!(!weights.read_ahead(), "nothing to ask for in memory");
    }
}
