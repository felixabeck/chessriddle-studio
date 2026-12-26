/// The field is private to this submodule so a pathname-opened `File` cannot be
/// substituted at the `main.rs` call sites.
mod mint {
    pub(crate) struct VerifiedFile(crate::infra::inode_ownership::OwnedFile);

    impl VerifiedFile {
        pub(super) fn from_resolved(resolved: &mut super::super::ResolvedPath) -> Option<Self> {
            resolved.take_file().map(Self)
        }

        pub(in crate::infra::path_authority) fn into_inner(
            self,
        ) -> crate::infra::inode_ownership::OwnedFile {
            self.0
        }

        pub(in crate::infra::path_authority) fn as_file(
            &self,
        ) -> &crate::infra::inode_ownership::OwnedFile {
            &self.0
        }

        pub(in crate::infra::path_authority) fn sha256(
            &mut self,
            #[cfg(test)] observer: Option<
                &std::sync::Arc<dyn super::super::ActivationObserver + Send + Sync>,
            >,
        ) -> Result<(u64, String), super::super::Error> {
            super::super::sha256_open_file(
                &mut self.0,
                #[cfg(test)]
                observer,
            )
        }

        #[cfg(all(test, unix))]
        pub(in crate::infra::path_authority) fn try_clone_inner(
            &self,
        ) -> std::io::Result<crate::infra::inode_ownership::OwnedFile> {
            self.0.try_clone()
        }
    }
}

pub(crate) use mint::VerifiedFile;

impl super::PathAuthority {
    /// Opens an exact, revalidated image capability and applies the pre-read
    /// metadata bound. The caller reads through [`super::read_verified_image_bytes`] or
    /// [`super::read_engine_image_bytes`] after the authority guard has been dropped.
    pub(super) fn open_image_path(
        &mut self,
        path: &super::PathRef,
        max_bytes: usize,
    ) -> Result<(VerifiedFile, u64), super::Error> {
        self.open_bounded_file(path, super::PathOperation::ImageRead, max_bytes, "image")
    }

    /// Opens a document the user picked for a notes import (Coach 5a) through its
    /// [`super::PathOperation::DocumentRead`] grant and applies the pre-read metadata bound. The
    /// caller reads through [`super::read_verified_document_bytes`] after the guard has been
    /// dropped.
    pub(super) fn open_document_path(
        &mut self,
        path: &super::PathRef,
        max_bytes: usize,
    ) -> Result<(VerifiedFile, u64), super::Error> {
        self.open_bounded_file(
            path,
            super::PathOperation::DocumentRead,
            max_bytes,
            "document",
        )
    }

    /// Opens a chess book through its [`super::PathOperation::PdfBookRead`] grant or capability and
    /// applies the pre-read metadata bound. The caller reads through
    /// [`super::read_verified_document_bytes`] after the guard has been dropped.
    pub(super) fn open_pdf_book_path(
        &mut self,
        path: &super::PathRef,
        max_bytes: usize,
    ) -> Result<(VerifiedFile, u64), super::Error> {
        self.open_bounded_file(path, super::PathOperation::PdfBookRead, max_bytes, "book")
    }

    /// Resolves `path` for exactly `operation`, refuses a capability that is not a file or whose
    /// metadata length is beyond `max_bytes`, and answers the no-follow descriptor with that length.
    fn open_bounded_file(
        &mut self,
        path: &super::PathRef,
        operation: super::PathOperation,
        max_bytes: usize,
        what: &str,
    ) -> Result<(VerifiedFile, u64), super::Error> {
        let not_a_file = || super::Error::InvalidInput(format!("{what} capability is not a file"));
        let mut resolved = self.resolve(path, operation, &[])?;
        let declared = resolved.file().ok_or_else(not_a_file)?.metadata()?.len();
        if declared > max_bytes as u64 {
            return Err(super::Error::ResourceLimit(format!(
                "{what} exceeds the supported size limit"
            )));
        }
        let file = VerifiedFile::from_resolved(&mut resolved).ok_or_else(not_a_file)?;
        Ok((file, declared))
    }

    /// Opens an exact, revalidated engine image capability and applies the pre-read
    /// metadata bound. The caller reads through [`super::read_engine_image_bytes`] after the
    /// authority guard has been dropped.
    pub(super) fn open_engine_image(
        &mut self,
        image: &super::EngineImageHandle,
        max_bytes: usize,
    ) -> Result<(VerifiedFile, u64), super::Error> {
        self.open_image_path(image.path_ref(), max_bytes)
    }

    /// Resolves the leaf of a reserved download inside its root and retains its no-follow
    /// descriptor. The mint stays in this file, see `mint`.
    pub(super) fn open_download_artifact(
        &mut self,
        root: &super::PathRef,
        leaf: std::ffi::OsString,
    ) -> Result<VerifiedFile, super::Error> {
        let mut resolved = self.resolve(root, super::PathOperation::DownloadFile, &[leaf])?;
        VerifiedFile::from_resolved(&mut resolved)
            .ok_or_else(|| super::Error::Conflict("artifact target is not a regular file".into()))
    }
}
