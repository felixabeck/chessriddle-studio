//! Unpacking downloaded archives into a private staging directory, within the size limits.
use super::*;

const MAX_ARCHIVE_PATH_BYTES: usize = 1024;
pub(super) const TAR_BLOCK_SIZE: usize = 512;
pub(super) const USTAR_MAGIC_OFFSET: usize = 257;
const USTAR_MAGIC: &[u8; 5] = b"ustar";
pub(super) const TAR_CHECKSUM_FIELD: std::ops::Range<usize> = 148..156;
#[cfg(unix)]
pub(super) const MAX_ARCHIVE_PATH_COMPONENTS: usize = crate::infra::fs::MAX_REMOVE_TREE_DEPTH - 1;

#[cfg(test)]
pub(super) fn private_tempdir_in(prefix: &str, parent: &Path) -> Result<tempfile::TempDir, Error> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(prefix);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder
        .tempdir_in(parent)
        .map_err(|error| Error::Io(Box::new(error)))
}

pub(super) fn validate_archive_path(path: &str) -> Result<PathBuf, Error> {
    if path.is_empty() || path.len() > MAX_ARCHIVE_PATH_BYTES {
        return Err(Error::InvalidInput("Invalid path length".into()));
    }
    let p = Path::new(path);
    if p.is_absolute() {
        return Err(Error::InvalidInput("Absolute path in archive".into()));
    }
    #[cfg(unix)]
    let mut normal_components = 0usize;
    for component in p.components() {
        match component {
            std::path::Component::Prefix(_) => {
                return Err(Error::InvalidInput("Prefix in path".into()))
            }
            std::path::Component::RootDir => {
                return Err(Error::InvalidInput("Root dir in path".into()))
            }
            std::path::Component::ParentDir => {
                return Err(Error::InvalidInput("Parent dir in path".into()))
            }
            std::path::Component::Normal(n) => {
                #[cfg(unix)]
                {
                    normal_components += 1;
                }
                let s = n.to_string_lossy();
                if s.contains('\0') {
                    return Err(Error::InvalidInput("Null byte in path".into()));
                }
            }
            std::path::Component::CurDir => {}
        }
    }
    #[cfg(unix)]
    if normal_components > MAX_ARCHIVE_PATH_COMPONENTS {
        // Experimentally, removing an installed tree accepts one fewer archive component than
        // `MAX_REMOVE_TREE_DEPTH`: the installed staging root occupies removal depth zero.
        return Err(Error::ResourceLimit(
            "Archive path has too many components".into(),
        ));
    }
    // Only Normal names: Path::components keeps a leading CurDir (`./foo` stays `./foo`),
    // which the owned staging walk refuses. Middle `.` and trailing slashes are already dropped.
    Ok(p.components()
        .filter(|component| matches!(component, std::path::Component::Normal(_)))
        .collect())
}

pub(super) fn map_zip_error(error: zip::result::ZipError, message: &str) -> Error {
    match error {
        zip::result::ZipError::Io(source) => Error::Io(Box::new(source)),
        _ => Error::InvalidInput(message.into()),
    }
}

#[cfg(test)]
fn create_test_archive_staging(
    pin: &std::fs::File,
    dest_parent: &Path,
    prefix: &str,
) -> Result<crate::infra::fs::OwnedStagingDir, Error> {
    // Standalone fixtures supply both a logical locator and a pin. Production's closed
    // resolution door makes this relationship structural instead.
    let logical_parent = crate::infra::fs::open_parent_no_follow(&dest_parent.join("installed"))?;
    if crate::infra::path_authority::opened_file_identity(&logical_parent)?
        != crate::infra::path_authority::opened_file_identity(pin)?
    {
        return Err(Error::Conflict(
            "archive staging parent changed concurrently".into(),
        ));
    }
    crate::infra::fs::OwnedStagingDir::create_in(
        pin,
        prefix,
        crate::infra::fs::NewEntryAccess::Private,
    )
}

#[cfg(test)]
pub(super) fn extract_zip_cancellable(
    file: std::fs::File,
    pin: &std::fs::File,
    dest_parent: &Path,
    dest_leaf: &OsStr,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let staging = create_test_archive_staging(pin, dest_parent, ".zip")?;
    let source = prepare_zip_cancellable(file, staging, limits, cancellation)?;
    install_extracted_tree(source, pin, dest_parent, dest_leaf, cancellation)
}

pub(super) fn prepare_zip_cancellable(
    file: std::fs::File,
    staging: crate::infra::fs::OwnedStagingDir,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
) -> Result<crate::infra::fs::OwnedStagingDir, Error> {
    let mut archive =
        zip::ZipArchive::new(file).map_err(|error| map_zip_error(error, "Invalid zip archive"))?;

    let mut total_expanded = 0u64;
    if archive.len() > limits.entries {
        return Err(Error::ResourceLimit("Too many entries in zip".into()));
    }

    for i in 0..archive.len() {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let mut file = archive
            .by_index(i)
            .map_err(|error| map_zip_error(error, "Invalid zip entry"))?;

        let validated_path = validate_archive_path(file.name())?;

        let size = file.size();
        if size > limits.per_entry {
            return Err(Error::ResourceLimit("Zip entry too large".into()));
        }

        let compressed_size = file.compressed_size();
        if compressed_size > 0 && size > compressed_size.saturating_mul(limits.ratio) {
            return Err(Error::ResourceLimit(
                "High compression ratio detected".into(),
            ));
        }

        if (*file.name()).ends_with('/') {
            staging.ensure_relative_directory(&validated_path)?;
        } else {
            write_regular_archive_entry(
                &mut file,
                &staging,
                &validated_path,
                size,
                &mut total_expanded,
                limits.expanded,
                cancellation,
            )?;
        }
    }

    Ok(staging)
}

#[cfg(test)]
pub(super) fn extract_tar_cancellable(
    file: std::fs::File,
    pin: &std::fs::File,
    dest_parent: &Path,
    dest_leaf: &OsStr,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let staging = create_test_archive_staging(pin, dest_parent, ".tar")?;
    let source = prepare_tar_cancellable(file, staging, limits, cancellation)?;
    install_extracted_tree(source, pin, dest_parent, dest_leaf, cancellation)
}

pub(super) fn prepare_tar_cancellable(
    file: std::fs::File,
    staging: crate::infra::fs::OwnedStagingDir,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
) -> Result<crate::infra::fs::OwnedStagingDir, Error> {
    let mut archive = tar::Archive::new(file);
    let mut entry_count = 0;
    let mut total_expanded = 0u64;

    for entry in archive.entries()? {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let mut entry = entry?;

        entry_count += 1;
        if entry_count > limits.entries {
            return Err(Error::ResourceLimit("Too many entries in tar".into()));
        }

        let path_cow = entry.path()?;
        let path_str = path_cow
            .to_str()
            .ok_or_else(|| Error::InvalidInput("Non-Unicode path in archive".into()))?;
        let validated_path = validate_archive_path(path_str)?;

        let header = entry.header();
        let entry_type = header.entry_type();
        if !entry_type.is_file() && !entry_type.is_dir() {
            return Err(Error::InvalidInput(
                "Special files/links not allowed in archive".into(),
            ));
        }

        let size = entry.size();
        if size > limits.per_entry {
            return Err(Error::ResourceLimit("Tar entry too large".into()));
        }

        if entry_type.is_dir() {
            staging.ensure_relative_directory(&validated_path)?;
        } else {
            write_regular_archive_entry(
                &mut entry,
                &staging,
                &validated_path,
                size,
                &mut total_expanded,
                limits.expanded,
                cancellation,
            )?;
        }
    }

    Ok(staging)
}

fn write_regular_archive_entry(
    input: &mut impl Read,
    staging: &crate::infra::fs::OwnedStagingDir,
    relative: &Path,
    per_entry_limit: u64,
    total_expanded: &mut u64,
    total_limit: u64,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    #[cfg(all(test, unix))]
    {
        let mut bytes = Vec::new();
        bounded_copy(
            input,
            &mut bytes,
            per_entry_limit,
            total_expanded,
            total_limit,
            cancellation,
        )?;
        staging.ensure_relative_directory(relative.parent().unwrap_or(Path::new("")))?;
        crate::infra::test_executable::publish_test_archive_entry(
            staging.directory()?,
            relative,
            &bytes,
        )?;
    }
    #[cfg(not(all(test, unix)))]
    {
        let mut outfile = staging.create_relative_regular(relative)?;
        bounded_copy(
            input,
            &mut outfile,
            per_entry_limit,
            total_expanded,
            total_limit,
            cancellation,
        )?;
    }
    Ok(())
}

#[cfg(test)]
type ArchivePreInstallHook = Box<dyn FnOnce(&Path)>;

#[cfg(test)]
std::thread_local! {
    static ARCHIVE_PRE_INSTALL_HOOK:
        std::cell::RefCell<Option<ArchivePreInstallHook>> =
        const { std::cell::RefCell::new(None) };
}

/// Sets a one-shot hook in the shared installer, before cancellation and parent identity checks.
#[cfg(test)]
pub(super) fn set_archive_pre_install_hook(hook: Option<ArchivePreInstallHook>) {
    ARCHIVE_PRE_INSTALL_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(test)]
fn run_archive_pre_install_hook(dest_parent: &Path) {
    let hook = ARCHIVE_PRE_INSTALL_HOOK.with(|slot| slot.borrow_mut().take());
    if let Some(hook) = hook {
        hook(dest_parent);
    }
}

#[cfg(test)]
pub(super) type CoreAfterPinHook = Box<dyn FnOnce(&Path) + Send>;

#[cfg(test)]
pub(super) static CORE_AFTER_PIN_HOOKS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, CoreAfterPinHook>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
pub(super) static ARCHIVE_GZIP_SCRATCH_HOOKS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, CoreAfterPinHook>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
pub(super) static ARCHIVE_PAYLOAD_HOOKS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, CoreAfterPinHook>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
type ArchivePayloadCreatedHook = Box<dyn FnOnce(&std::fs::File) + Send>;

#[cfg(test)]
pub(super) static ARCHIVE_PAYLOAD_CREATED_HOOKS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, ArchivePayloadCreatedHook>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
pub(super) static ARCHIVE_PAYLOAD_CREATE_FAULTS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, Error>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
pub(super) static ARCHIVE_PAYLOAD_NETWORK_DONE_HOOKS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, CoreAfterPinHook>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
pub(super) static ARCHIVE_PAYLOAD_CLEANUP_HOOKS: std::sync::Mutex<
    std::collections::BTreeMap<PathBuf, CoreAfterPinHook>,
> = std::sync::Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
pub(super) fn run_archive_payload_create_fault(target: &Path) -> Result<(), Error> {
    match ARCHIVE_PAYLOAD_CREATE_FAULTS.lock().unwrap().remove(target) {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

#[cfg(test)]
pub(super) fn run_archive_payload_created_hook(target: &Path, file: &std::fs::File) {
    let hook = ARCHIVE_PAYLOAD_CREATED_HOOKS.lock().unwrap().remove(target);
    if let Some(hook) = hook {
        hook(file);
    }
}

/// Keyed by the unique test target so a different operation cannot consume the hook.
#[cfg(test)]
pub(super) fn set_core_after_pin_hook(path: &Path, hook: Option<CoreAfterPinHook>) {
    let mut hooks = CORE_AFTER_PIN_HOOKS.lock().unwrap();
    if let Some(hook) = hook {
        assert!(hooks.insert(path.to_path_buf(), hook).is_none());
    } else {
        hooks.remove(path);
    }
}

#[cfg(test)]
pub(super) fn run_path_hook(
    hooks: &std::sync::Mutex<std::collections::BTreeMap<PathBuf, CoreAfterPinHook>>,
    path: &Path,
) {
    let hook = hooks.lock().unwrap().remove(path);
    if let Some(hook) = hook {
        hook(path);
    }
}

pub(super) fn archive_payload_required() -> Error {
    Error::InvalidInput("Download payload must be a zip, tar or tar.gz archive".into())
}

pub(super) fn validate_prepared_tree(
    source: &crate::infra::fs::OwnedStagingDir,
    pin: &std::fs::File,
    _dest_parent: &Path,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    #[cfg(test)]
    run_archive_pre_install_hook(_dest_parent);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    if crate::infra::path_authority::opened_file_identity(pin)? != source.parent_identity()? {
        return Err(Error::Conflict(
            "archive staging parent changed concurrently".into(),
        ));
    }
    Ok(())
}

/// Installs an adopted tree only after the shared preparation checks.
#[cfg(test)]
pub(super) fn install_extracted_tree(
    mut source: crate::infra::fs::OwnedStagingDir,
    pin: &std::fs::File,
    _dest_parent: &Path,
    dest_leaf: &OsStr,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    validate_prepared_tree(&source, pin, _dest_parent, cancellation)?;
    crate::infra::fs::install_staging_dir_at(&mut source, pin, dest_leaf)
}

/// Recognizes a full ustar header using the POSIX unsigned checksum.
pub(super) fn is_ustar_header(block: &[u8]) -> bool {
    let Some(block) = block.get(..TAR_BLOCK_SIZE) else {
        return false;
    };
    if &block[USTAR_MAGIC_OFFSET..USTAR_MAGIC_OFFSET + USTAR_MAGIC.len()] != USTAR_MAGIC {
        return false;
    }

    let field = &block[TAR_CHECKSUM_FIELD];
    let start = field
        .iter()
        .position(|&byte| byte != b' ')
        .unwrap_or(field.len());
    let field = &field[start..];
    let digits = field
        .iter()
        .take_while(|&&byte| matches!(byte, b'0'..=b'7'))
        .count();
    if digits == 0
        || field[digits..]
            .iter()
            .any(|&byte| !matches!(byte, 0 | b' '))
    {
        return false;
    }
    let stored_checksum = field[..digits]
        .iter()
        .fold(0_u32, |sum, &byte| sum * 8 + u32::from(byte - b'0'));
    let checksum: u32 = block
        .iter()
        .enumerate()
        .map(|(index, &byte)| {
            u32::from(if TAR_CHECKSUM_FIELD.contains(&index) {
                b' '
            } else {
                byte
            })
        })
        .sum();
    stored_checksum == checksum
}

/// Peeks at the decompressed header, leaving the compressed file rewound for extraction.
pub(super) fn gzip_is_tar(file: &mut std::fs::File) -> Result<bool, Error> {
    use std::io::{Seek, SeekFrom};
    file.seek(SeekFrom::Start(0))?;
    let mut head = Vec::with_capacity(TAR_BLOCK_SIZE);
    flate2::read::GzDecoder::new(&mut *file)
        .take(TAR_BLOCK_SIZE as u64)
        .read_to_end(&mut head)?;
    file.seek(SeekFrom::Start(0))?;
    Ok(is_ustar_header(&head))
}

#[cfg(test)]
fn extract_gz_cancellable(
    file: std::fs::File,
    pin: &std::fs::File,
    dest_parent: &Path,
    dest_leaf: &OsStr,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let staging = create_test_archive_staging(pin, dest_parent, ".tar")?;
    let source = prepare_gz_cancellable(file, dest_parent, staging, limits, cancellation)?;
    install_extracted_tree(source, pin, dest_parent, dest_leaf, cancellation)
}

pub(super) fn prepare_gz_cancellable(
    mut file: std::fs::File,
    dest_parent: &Path,
    staging: crate::infra::fs::OwnedStagingDir,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
) -> Result<crate::infra::fs::OwnedStagingDir, Error> {
    if !gzip_is_tar(&mut file)? {
        return Err(archive_payload_required());
    }
    use std::io::{Seek, SeekFrom};
    let compressed = file.metadata()?.len();
    // Bound the entire decompressed stream (headers and padding included) before tar
    // publication. The tar extractor still enforces entry count and per-entry limits.
    #[cfg(test)]
    run_path_hook(&ARCHIVE_GZIP_SCRATCH_HOOKS, dest_parent);
    #[cfg(not(test))]
    let _ = dest_parent;
    let mut tar_file = tempfile::tempfile()?;
    let mut decoder = flate2::read::GzDecoder::new(file);
    bounded_stream_copy(
        &mut decoder,
        &mut tar_file,
        compressed,
        limits,
        cancellation,
        StreamLimitMessages {
            ratio: "High tar-in-gzip compression ratio detected",
            expansion: "Tar-in-gzip expansion limit exceeded",
        },
    )?;
    tar_file.seek(SeekFrom::Start(0))?;
    prepare_tar_cancellable(tar_file, staging, limits, cancellation)
}

pub(super) fn bounded_copy(
    input: &mut impl Read,
    output: &mut impl Write,
    per_entry_limit: u64,
    total_expanded: &mut u64,
    total_limit: u64,
    cancellation: &CancellationToken,
) -> Result<u64, Error> {
    let mut buffer = [0u8; 64 * 1024];
    let mut written = 0u64;
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let read = input.read(&mut buffer)?;
        if read == 0 {
            return Ok(written);
        }
        written = written
            .checked_add(read as u64)
            .ok_or_else(|| Error::ResourceLimit("Archive entry size overflow".into()))?;
        *total_expanded = total_expanded
            .checked_add(read as u64)
            .ok_or_else(|| Error::ResourceLimit("Archive expanded size overflow".into()))?;
        if written > per_entry_limit || *total_expanded > total_limit {
            return Err(Error::ResourceLimit(
                "Archive expansion limit exceeded".into(),
            ));
        }
        output.write_all(&buffer[..read])?;
    }
}

pub(super) fn copy_cancellable(
    input: &mut impl Read,
    output: &mut impl Write,
    cancellation: &CancellationToken,
) -> Result<u64, Error> {
    let mut buffer = [0_u8; 64 * 1024];
    let mut copied = 0_u64;
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let read = input.read(&mut buffer)?;
        if read == 0 {
            return Ok(copied);
        }
        output.write_all(&buffer[..read])?;
        copied = copied.checked_add(read as u64).ok_or_else(|| {
            Error::ResourceLimit("download payload exceeds supported size".into())
        })?;
    }
}

#[cfg(test)]
type ArchiveExtractor = fn(
    std::fs::File,
    &std::fs::File,
    &Path,
    &OsStr,
    ArchiveLimits,
    &CancellationToken,
) -> Result<(), Error>;

#[cfg(test)]
fn extract_archive_for_test(
    file: std::fs::File,
    target_path: &Path,
    limits: ArchiveLimits,
    extractor: ArchiveExtractor,
) -> Result<(), Error> {
    let (Some(dest_parent), Some(dest_leaf)) = (target_path.parent(), target_path.file_name())
    else {
        return Err(Error::InvalidInput(
            "archive target needs a parent and a leaf".into(),
        ));
    };
    let pin = crate::infra::fs::open_parent_no_follow(target_path)?;
    extractor(
        file,
        &pin,
        dest_parent,
        dest_leaf,
        limits,
        &CancellationToken::new(),
    )
}

#[cfg(test)]
pub(super) fn extract_zip(
    file: std::fs::File,
    target_path: &Path,
    limits: ArchiveLimits,
) -> Result<(), Error> {
    extract_archive_for_test(file, target_path, limits, extract_zip_cancellable)
}

#[cfg(test)]
pub(super) fn extract_tar(
    file: std::fs::File,
    target_path: &Path,
    limits: ArchiveLimits,
) -> Result<(), Error> {
    extract_archive_for_test(file, target_path, limits, extract_tar_cancellable)
}

#[cfg(test)]
pub(super) fn extract_gz(
    file: std::fs::File,
    target_path: &Path,
    limits: ArchiveLimits,
) -> Result<(), Error> {
    extract_archive_for_test(file, target_path, limits, extract_gz_cancellable)
}
