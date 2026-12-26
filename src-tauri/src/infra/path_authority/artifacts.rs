//! The download flow: a reservation is stored before the target is replaced, the installed file is
//! marked and hashed, and only then published as a capability. An interrupted download is
//! recovered from the same record at the next start.
use super::*;
use sha2::{Digest, Sha256};
use std::io::{Read, Seek};

/// A completed native download with a usable opaque file capability. Durability uncertainty is
/// reported without asking callers to retry a mutation that may already have committed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactPublication {
    pub handle: FileWorkspaceHandle,
    pub durability: CommitDurability,
}

#[derive(Clone)]
pub(crate) struct PendingArtifactReservation {
    pub(super) id: PathRef,
    pub(super) payload_size: u64,
    pub(super) payload_sha256: String,
}

/// Durable intent recorded before an atomic download replacement. It lets a restarted authority
/// either activate the newly installed exact file or discard an intent whose replacement never
/// happened; neither state exposes a native path to the renderer.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct PendingArtifact {
    pub(super) id: PathRef,
    pub(super) root: PathRef,
    pub(super) filename: NativePath,
    pub(super) display_name: String,
    pub(super) operations: Vec<PathOperation>,
    pub(super) baseline: Option<Identity>,
    /// The target root and exact staged bytes are part of the durable intent.
    /// Recovery never infers publication from an inode merely differing from baseline.
    #[serde(default)]
    pub(super) root_identity: Option<Identity>,
    #[serde(default)]
    pub(super) payload_size: u64,
    #[serde(default)]
    pub(super) payload_sha256: String,
    #[serde(default)]
    pub(super) payload_bound: bool,
    /// Written durably only after `renameat` and verified through a no-follow FD. This prevents
    /// a byte-identical outsider replacement from satisfying a merely content-based recovery.
    #[serde(default)]
    pub(super) installed_identity: Option<Identity>,
    #[serde(default)]
    pub(super) installed_ctime_nanos: Option<i128>,
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ActivationObserverStage {
    BeforeRead,
    PostVerification,
    CommitBeforeRetainedDescriptorValidation,
}

#[cfg(test)]
pub(crate) trait ActivationObserver: Send + Sync {
    fn observe(&self, stage: ActivationObserverStage);
}

/// Prepared artifact activation evidence produced by [`PathAuthority::prepare_download_artifact`].
/// Retains the exact no-follow descriptor, pending intent, and root identity evidence.
/// Fields and constructors are private to this module so callers outside cannot manufacture
/// verified activation evidence.
pub(super) struct PreparedArtifactActivation {
    descriptor: VerifiedFile,
    pending: PendingArtifact,
    root_id: PathRef,
    root_path: PathBuf,
    root_identity: Identity,
    prepared_identity: Identity,
    prepared_change_stamp: i128,
    #[cfg(test)]
    observer: Option<Arc<dyn ActivationObserver + Send + Sync>>,
}

/// Distinct content-verified activation evidence constructed solely by successful descriptor
/// hashing inside [`PreparedArtifactActivation::verify`]. Retains the descriptor until publication finishes.
pub(super) struct ContentVerifiedArtifactActivation {
    descriptor: VerifiedFile,
    pending: PendingArtifact,
    root_id: PathRef,
    root_path: PathBuf,
    root_identity: Identity,
    verified_identity: Identity,
    verified_change_stamp: i128,
    #[cfg(test)]
    observer: Option<Arc<dyn ActivationObserver + Send + Sync>>,
}

impl PreparedArtifactActivation {
    /// Hashes the retained descriptor against the journalled size/digest without holding
    /// any authority reference or mutex lock, and verifies descriptor identity and change stamp after reading.
    pub(super) fn verify(mut self) -> Result<ContentVerifiedArtifactActivation, Error> {
        #[cfg(test)]
        let (size, digest) = self.descriptor.sha256(self.observer.as_ref())?;
        #[cfg(not(test))]
        let (size, digest) = self.descriptor.sha256()?;

        if size != self.pending.payload_size || digest != self.pending.payload_sha256 {
            return Err(Error::Conflict(
                "download artifact payload differs from its durable reservation".into(),
            ));
        }
        let (a, b) = opened_file_identity(self.descriptor.as_file())?;
        let post_identity = Identity { a, b };
        let post_change_stamp = opened_file_change_stamp(self.descriptor.as_file())?;
        if post_identity != self.prepared_identity
            || post_change_stamp != self.prepared_change_stamp
        {
            return Err(Error::Conflict(
                "download artifact has no durable post-rename identity marker".into(),
            ));
        }
        #[cfg(test)]
        if let Some(observer) = &self.observer {
            observer.observe(ActivationObserverStage::PostVerification);
        }
        Ok(ContentVerifiedArtifactActivation {
            descriptor: self.descriptor,
            pending: self.pending,
            root_id: self.root_id,
            root_path: self.root_path,
            root_identity: self.root_identity,
            verified_identity: post_identity,
            verified_change_stamp: post_change_stamp,
            #[cfg(test)]
            observer: self.observer,
        })
    }
}

pub(crate) async fn hash_staged_payload_cancellable(
    mut file: fs::File,
    cancellation: tokio_util::sync::CancellationToken,
) -> Result<(fs::File, (u64, String)), Error> {
    crate::infra::blocking::BLOCKING_GATEWAY
        .spawn_cancellable(cancellation, move |token| {
            file.rewind()?;
            let payload = sha256_reader_cancellable(&mut file, token)?;
            Ok((file, payload))
        })
        .await
}

#[cfg(all(test, unix))]
pub(super) fn sha256_file(path: &Path) -> Result<(u64, String), Error> {
    let mut file = fs::File::open(path)?;
    sha256_open_file(&mut file, None)
}

pub(super) fn sha256_reader_cancellable(
    reader: &mut impl Read,
    cancellation: &tokio_util::sync::CancellationToken,
) -> Result<(u64, String), Error> {
    sha256_read_core(
        reader,
        &mut [0_u8; 64 * 1024],
        || {
            if cancellation.is_cancelled() {
                Err(Error::Cancellation)
            } else {
                Ok(())
            }
        },
        |_| Ok(()),
    )
}

pub(super) fn sha256_read_core(
    reader: &mut impl Read,
    buffer: &mut [u8],
    mut before_read: impl FnMut() -> Result<(), Error>,
    mut account_read: impl FnMut(u64) -> Result<(), Error>,
) -> Result<(u64, String), Error> {
    let mut hasher = Sha256::new();
    let mut size = 0_u64;
    loop {
        before_read()?;
        let read = reader.read(buffer)?;
        if read == 0 {
            break;
        }
        size = size.checked_add(read as u64).ok_or_else(|| {
            Error::ResourceLimit("artifact payload exceeds supported size".into())
        })?;
        account_read(read as u64)?;
        hasher.update(&buffer[..read]);
    }
    Ok((size, format!("{:x}", hasher.finalize())))
}

/// Activates the download artifact through a single blocking worker where payload hashing
/// occurs outside the authority lock. Locks to persist the post-rename marker and prepare,
/// drops the lock to verify the descriptor, then reacquires the lock to commit.
pub(crate) async fn activate_download_artifact_runtime(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    reservation: &PendingArtifactReservation,
    installed_identity: (u64, u64),
    installed_ctime_nanos: i128,
) -> Result<ArtifactPublication, Error> {
    let authority = authority.clone();
    let reservation = reservation.clone();
    crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            let prepared = {
                authority.with_paths_unasked(|auth| {
                    auth.mark_download_artifact_committed(
                        &reservation,
                        installed_identity,
                        installed_ctime_nanos,
                    )?;
                    auth.prepare_download_artifact(&reservation)
                })??
            };
            let verified = prepared.verify()?;
            authority.with_paths_unasked(|auth| auth.commit_download_artifact(verified))?
        })
        .await
}

pub(super) fn sha256_open_file(
    file: &mut impl Read,
    #[cfg(test)] observer: Option<&Arc<dyn ActivationObserver + Send + Sync>>,
) -> Result<(u64, String), Error> {
    sha256_read_core(
        file,
        &mut [0_u8; 64 * 1024],
        || {
            #[cfg(test)]
            if let Some(observer) = observer {
                observer.observe(ActivationObserverStage::BeforeRead);
            }
            Ok(())
        },
        |_| Ok(()),
    )
}

/// Change stamp paired with the opaque file identity. It is never a standalone authority check:
/// Unix uses inode ctime; Windows uses the handle's last-write FILETIME. Platforms without a
/// stable handle timestamp reject post-rename marker publication rather than making a claim.
pub(super) fn opened_file_change_stamp(file: &impl FileMetadata) -> Result<i128, Error> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata()?;
        return Ok(i128::from(metadata.ctime()) * 1_000_000_000 + i128::from(metadata.ctime_nsec()));
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return Ok(i128::from(file.metadata()?.last_write_time()));
    }
    #[allow(unreachable_code)]
    Err(crate::infra::platform_support::unsupported_plural(
        "post-rename marker timestamps",
    ))
}

impl PathAuthority {
    /// Copies the authority markers needed to classify a download before a single-use dialog
    /// grant is consumed by [`Self::resolve`].
    pub(crate) fn download_operations(
        &mut self,
        id: &PathRef,
    ) -> Result<Vec<PathOperation>, Error> {
        self.evict_dialogs();
        if self.pending_unpersisted_removals.contains(&id.id) {
            return Err(Error::InvalidInput(
                "workspace entry is not persistent".into(),
            ));
        }
        if let Some(operations) = self
            .persistent
            .get(&id.id)
            .map(|entry| entry.stored.operations.clone())
        {
            self.session_protected_ids.insert(id.id.clone());
            return Ok(operations);
        }
        self.dialogs
            .get(&id.id)
            .map(|grant| grant.entry.stored.operations.clone())
            .ok_or_else(|| Error::InvalidInput("unknown, revoked, or expired path grant".into()))
    }

    pub(crate) fn download_destination_is_known(&self, id: &PathRef) -> bool {
        !self.pending_unpersisted_removals.contains(&id.id)
            && self.persistent.get(&id.id).is_some_and(|entry| {
                entry.stored.purpose == Some(EntryPurpose::DownloadDestination)
            })
    }

    /// Persists a recovery intent before the download target is mutated. It binds the root inode,
    /// single leaf, and the caller-supplied SHA-256/size of the already-complete staging payload.
    /// The reservation has no renderer-visible capability and cannot be used to access the target
    /// until activation.
    pub(crate) fn reserve_download_artifact(
        &mut self,
        root: &PathRef,
        filename: OsString,
        (payload_size, payload_sha256): (u64, String),
        display_name: impl Into<String>,
        operations: Vec<PathOperation>,
    ) -> Result<PendingArtifactReservation, Error> {
        validate_components(std::slice::from_ref(&filename))?;
        if operations.is_empty() {
            return Err(Error::InvalidInput(
                "download artifact requires operations".into(),
            ));
        }
        let root_entry = self
            .persistent
            .get(&root.id)
            .cloned()
            .ok_or_else(|| Error::InvalidInput("download root must be persistent".into()))?;
        if !root_entry.stored.target_is_dir
            || !root_entry
                .stored
                .operations
                .contains(&PathOperation::DownloadFile)
        {
            return Err(Error::InvalidInput(
                "capability is not a download root".into(),
            ));
        }
        let acquired = acquire_stored_target(
            &root_entry.stored,
            AcquireShape::Root,
            "download root changed before artifact reservation",
        )?;
        let root_path = acquired.path;
        let root_identity = acquired.identity;
        let path = root_path.join(&filename);
        let baseline = match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
                return Err(Error::InvalidInput(
                    "download artifact target must be a regular file".into(),
                ));
            }
            Ok(_) => Some(identity(&path)?),
            Err(error) if crate::error::is_missing_entry_io(&error) => None,
            Err(error) => return Err(Error::from(error)),
        };
        let pending = PendingArtifact {
            id: PathRef::fresh(),
            root: root.clone(),
            filename: NativePath::from_path(&PathBuf::from(&filename)),
            display_name: display_name.into(),
            operations,
            baseline,
            root_identity: Some(root_identity),
            payload_size,
            payload_sha256,
            payload_bound: true,
            installed_identity: None,
            installed_ctime_nanos: None,
        };
        let mut next_pending = self.pending_artifacts.clone();
        next_pending.push(pending.clone());
        let durability = self.commit_registry(
            self.persistent.clone(),
            self.active_database_root.clone(),
            self.active_puzzle_root.clone(),
            self.active_engine_root.clone(),
            next_pending,
            None,
            false,
        )?;
        match durability {
            CommitDurability::Durable => {}
            CommitDurability::DurabilityUncertain(_) => {
                // The stage the commit reports is the registry write; what the caller must not do
                // is act on the reservation, so name that instead.
                return Err(Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::ArchiveReservationJournal,
                ));
            }
        }
        Ok(PendingArtifactReservation {
            id: pending.id,
            payload_size: pending.payload_size,
            payload_sha256: pending.payload_sha256,
        })
    }

    /// Records the exact no-follow inode installed by an already-completed rename. Failure or
    /// uncertain durability deliberately leaves the intent quarantined; callers must not retry
    /// the install because the target may already have changed.
    pub(crate) fn mark_download_artifact_committed(
        &mut self,
        reservation: &PendingArtifactReservation,
        installed_identity: (u64, u64),
        installed_ctime_nanos: i128,
    ) -> Result<(), Error> {
        let pending = self
            .pending_artifacts
            .iter()
            .find(|item| item.id == reservation.id)
            .cloned()
            .ok_or_else(|| Error::InvalidInput("unknown download artifact reservation".into()))?;
        if !pending.payload_bound {
            return Err(Error::Conflict(
                "legacy artifact intent is quarantined".into(),
            ));
        }
        let mut next = self.pending_artifacts.clone();
        let item = next
            .iter_mut()
            .find(|item| item.id == reservation.id)
            .expect("reservation was cloned from pending artifacts");
        item.installed_identity = Some(Identity {
            a: installed_identity.0,
            b: installed_identity.1,
        });
        item.installed_ctime_nanos = Some(installed_ctime_nanos);
        match self.commit_registry(
            self.persistent.clone(),
            self.active_database_root.clone(),
            self.active_puzzle_root.clone(),
            self.active_engine_root.clone(),
            next,
            None,
            true,
        )? {
            CommitDurability::Durable => Ok(()),
            CommitDurability::DurabilityUncertain(_) => Err(Error::CommittedDurabilityUncertain(
                crate::error::DurabilityStage::ArchiveCommitMarker,
            )),
        }
    }

    /// Prepares exactly the artifact covered by a durable reservation after atomic replacement.
    /// Retains the no-follow opened descriptor and validates the pending reservation, root,
    /// payload bound, post-rename identity marker and replacement baseline before reading bytes.
    /// Failed preparation leaves the durable intent in place so restart recovery can proceed
    /// without losing a published file.
    pub(super) fn prepare_download_artifact(
        &mut self,
        reservation: &PendingArtifactReservation,
    ) -> Result<PreparedArtifactActivation, Error> {
        let pending = self
            .pending_artifacts
            .iter()
            .find(|pending| pending.id == reservation.id)
            .cloned()
            .ok_or_else(|| Error::InvalidInput("unknown download artifact reservation".into()))?;
        if !pending.payload_bound {
            return Err(Error::Conflict(
                "download artifact payload differs from its durable reservation".into(),
            ));
        }
        let root = self
            .persistent
            .get(&pending.root.id)
            .cloned()
            .ok_or_else(|| {
                Error::Conflict("download root disappeared before artifact activation".into())
            })?;
        let acquired = acquire_stored_target(
            &root.stored,
            AcquireShape::Root,
            "download root changed before artifact activation",
        )?;
        let root_path = acquired.path;
        let root_identity = acquired.identity;
        if pending.root_identity.as_ref() != Some(&root_identity) {
            return Err(Error::Conflict(
                "download root changed before artifact activation".into(),
            ));
        }
        let filename = pending.filename.to_path()?;
        let leaf = filename
            .file_name()
            .ok_or_else(|| Error::InvalidInput("artifact reservation has no leaf".into()))?
            .to_os_string();
        let descriptor = self.open_download_artifact(&pending.root, leaf)?;
        let (a, b) = opened_file_identity(descriptor.as_file())?;
        let descriptor_identity = Identity { a, b };
        let descriptor_change_stamp = opened_file_change_stamp(descriptor.as_file())?;
        if pending.installed_identity.as_ref() != Some(&descriptor_identity)
            || pending.installed_ctime_nanos != Some(descriptor_change_stamp)
        {
            return Err(Error::Conflict(
                "download artifact has no durable post-rename identity marker".into(),
            ));
        }
        if pending
            .baseline
            .as_ref()
            .is_some_and(|baseline| baseline == &descriptor_identity)
        {
            return Err(Error::Conflict(
                "download artifact target was not replaced before activation".into(),
            ));
        }
        #[cfg(test)]
        let observer = self.activation_observer.clone();

        Ok(PreparedArtifactActivation {
            descriptor,
            pending,
            root_id: root.stored.id.clone(),
            root_path,
            root_identity,
            prepared_identity: descriptor_identity,
            prepared_change_stamp: descriptor_change_stamp,
            #[cfg(test)]
            observer,
        })
    }

    pub(super) fn commit_download_artifact(
        &mut self,
        verified: ContentVerifiedArtifactActivation,
    ) -> Result<ArtifactPublication, Error> {
        let current_pending = self
            .pending_artifacts
            .iter()
            .find(|pending| pending.id == verified.pending.id)
            .cloned()
            .ok_or_else(|| Error::InvalidInput("unknown download artifact reservation".into()))?;

        if current_pending.operations != verified.pending.operations
            || current_pending.root != verified.pending.root
            || current_pending.filename != verified.pending.filename
            || current_pending.root_identity != verified.pending.root_identity
            || current_pending.baseline != verified.pending.baseline
            || !current_pending.payload_bound
            || current_pending.payload_bound != verified.pending.payload_bound
            || current_pending.payload_size != verified.pending.payload_size
            || current_pending.payload_sha256 != verified.pending.payload_sha256
            || current_pending.installed_identity != verified.pending.installed_identity
            || current_pending.installed_ctime_nanos != verified.pending.installed_ctime_nanos
            || current_pending.display_name != verified.pending.display_name
        {
            return Err(Error::Conflict(
                "download artifact reservation changed before activation".into(),
            ));
        }

        let root = self
            .persistent
            .get(&verified.pending.root.id)
            .cloned()
            .ok_or_else(|| {
                Error::Conflict("download root disappeared before artifact activation".into())
            })?;
        if root.stored.id != verified.root_id {
            return Err(Error::Conflict(
                "download root changed before artifact activation".into(),
            ));
        }
        let acquired = acquire_stored_target(
            &root.stored,
            AcquireShape::Root,
            "download root changed before artifact activation",
        )?;
        let root_path = acquired.path;
        let root_identity = acquired.identity;
        if verified.pending.root_identity.as_ref() != Some(&root_identity)
            || root_identity != verified.root_identity
            || root_path != verified.root_path
        {
            return Err(Error::Conflict(
                "download root changed before artifact activation".into(),
            ));
        }

        let filename = verified.pending.filename.to_path()?;
        let leaf = filename
            .file_name()
            .ok_or_else(|| Error::InvalidInput("artifact reservation has no leaf".into()))?
            .to_os_string();
        let mut re_resolved =
            self.resolve(&verified.pending.root, PathOperation::DownloadFile, &[leaf])?;
        let (a, b) = re_resolved.parent_identity()?;
        let parent_identity = Identity { a, b };
        let current_file = re_resolved
            .take_file()
            .ok_or_else(|| Error::Conflict("artifact target is not a regular file".into()))?;
        let (cur_a, cur_b) = opened_file_identity(&current_file)?;
        let current_leaf_identity = Identity { a: cur_a, b: cur_b };
        let current_leaf_change_stamp = opened_file_change_stamp(&current_file)?;

        if current_leaf_identity != verified.verified_identity
            || current_leaf_change_stamp != verified.verified_change_stamp
        {
            return Err(Error::Conflict(
                "download artifact target changed before activation".into(),
            ));
        }

        #[cfg(test)]
        if let Some(observer) = &verified.observer {
            observer.observe(ActivationObserverStage::CommitBeforeRetainedDescriptorValidation);
        }

        let (ret_a, ret_b) = opened_file_identity(verified.descriptor.as_file())?;
        let retained_identity = Identity { a: ret_a, b: ret_b };
        let retained_change_stamp = opened_file_change_stamp(verified.descriptor.as_file())?;
        if retained_identity != verified.verified_identity
            || retained_change_stamp != verified.verified_change_stamp
        {
            return Err(Error::Conflict(
                "download artifact target changed before activation".into(),
            ));
        }

        let purpose = purpose_for_shape(
            PathClass::PersistentFile,
            false,
            &verified.pending.operations,
        );
        let operations = purpose
            .map(canonical_operations)
            .unwrap_or(verified.pending.operations);
        let stored = StoredEntry {
            id: verified.pending.id.clone(),
            display_name: verified.pending.display_name,
            class: PathClass::PersistentFile,
            purpose,
            operations,
            path: NativePath::from_path(&root_path.join(&filename)),
            identity: verified.verified_identity,
            parent_identity: Some(parent_identity),
            target_is_dir: false,
            practice_key: None,
            creation: None,
        };
        let mut candidate = self.persistent.clone();
        candidate.insert(
            stored.id.id.clone(),
            Entry {
                stored,
                availability: PathAvailability::Available,
            },
        );
        let next_pending: Vec<_> = self
            .pending_artifacts
            .iter()
            .filter(|pending| pending.id != verified.pending.id)
            .cloned()
            .collect();
        // Verification and the retained-descriptor checkpoint can outlive the earlier proof.
        // Re-prove the stored spelling immediately before publishing the capability.
        acquire_stored_target(
            &root.stored,
            AcquireShape::Root,
            "download root changed before artifact activation",
        )?;
        let durability = self.commit_registry(
            candidate,
            self.active_database_root.clone(),
            self.active_puzzle_root.clone(),
            self.active_engine_root.clone(),
            next_pending,
            None,
            true,
        )?;
        Ok(ArtifactPublication {
            handle: FileWorkspaceHandle::new(verified.pending.id),
            durability,
        })
    }

    /// Activates exactly the artifact covered by a durable reservation after atomic replacement.
    /// Module-private synchronous adapter used only by recovery and tests.
    pub(super) fn activate_download_artifact(
        &mut self,
        reservation: &PendingArtifactReservation,
    ) -> Result<ArtifactPublication, Error> {
        let prepared = self.prepare_download_artifact(reservation)?;
        let verified = prepared.verify()?;
        self.commit_download_artifact(verified)
    }

    pub(crate) fn abandon_download_artifact(&mut self, reservation: &PendingArtifactReservation) {
        let next_pending: Vec<_> = self
            .pending_artifacts
            .iter()
            .filter(|pending| pending.id != reservation.id)
            .cloned()
            .collect();
        if next_pending.len() == self.pending_artifacts.len() {
            return;
        }
        if let Err(error) = self.commit_registry(
            self.persistent.clone(),
            self.active_database_root.clone(),
            self.active_puzzle_root.clone(),
            self.active_engine_root.clone(),
            next_pending,
            None,
            true,
        ) {
            let category = error.category();
            let reservation_id = &reservation.id.id;
            log::warn!(
                "failed to abandon download artifact reservation {reservation_id}: {category}"
            );
        }
    }

    /// Recovery authorizes only the exact content bound before publication. A missing, changed,
    /// legacy-unbound, or conflicting target remains quarantined as intent; it is never inferred
    /// from a baseline inode difference and commits are never retried.
    pub(super) fn recover_pending_artifacts(&mut self) -> Result<(), Error> {
        let reservations: Vec<_> = self
            .pending_artifacts
            .iter()
            .map(|pending| PendingArtifactReservation {
                id: pending.id.clone(),
                payload_size: pending.payload_size,
                payload_sha256: pending.payload_sha256.clone(),
            })
            .collect();
        for reservation in reservations {
            let Some(pending) = self
                .pending_artifacts
                .iter()
                .find(|pending| pending.id == reservation.id)
                .cloned()
            else {
                continue;
            };
            let Some(root) = self.persistent.get(&pending.root.id) else {
                continue;
            };
            if self.startup_check_is_outstanding(&pending.root.id) {
                log::warn!(
                    "pending artifact recovery skipped for root {}: it did not answer yet",
                    root.stored.id.id
                );
                continue;
            }
            let root_path = match root.stored.path.to_path() {
                Ok(path) => path,
                Err(error) => {
                    log::warn!(
                        "pending artifact recovery skipped for root {}: {}",
                        root.stored.id.id,
                        error.category()
                    );
                    continue;
                }
            };
            let Ok(root_identity) = validate_target(&root_path, PathClass::PersistentCustomRoot)
            else {
                continue;
            };
            if !pending.payload_bound
                || pending.installed_identity.is_none()
                || pending.root_identity.as_ref() != Some(&root_identity)
            {
                continue;
            }
            // Activation resolves and hashes the no-follow opened file descriptor itself. A
            // mismatch is an expected quarantined state during restart, not an open failure.
            if let Err(error) = self.activate_download_artifact(&reservation) {
                let category = error.category();
                let reservation_id = &reservation.id.id;
                log::warn!(
                    "pending artifact recovery skipped for reservation {reservation_id}: {category}"
                );
            }
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn has_pending_artifact_filename(&self, filename: &std::path::Path) -> bool {
        self.pending_artifacts
            .iter()
            .any(|p| p.filename.to_path().is_ok_and(|path| path == filename))
    }

    #[cfg(test)]
    pub(crate) fn set_activation_observer(
        &mut self,
        observer: Option<Arc<dyn ActivationObserver + Send + Sync>>,
    ) {
        self.activation_observer = observer;
    }
}
