//! Sets the real stdout aside for frames and points the process's stdout at stderr, so that no
//! library message can ever land between two frames.

use std::fs::File;
use std::io;

#[cfg(unix)]
pub fn take() -> io::Result<File> {
    use std::os::fd::FromRawFd;
    // SAFETY: plain descriptor calls on the process's own standard descriptors; the duplicate is
    // owned by the returned file from here on.
    unsafe {
        let frames = libc::dup(libc::STDOUT_FILENO);
        if frames < 0 {
            return Err(io::Error::last_os_error());
        }
        if libc::dup2(libc::STDERR_FILENO, libc::STDOUT_FILENO) < 0 {
            let error = io::Error::last_os_error();
            libc::close(frames);
            return Err(error);
        }
        Ok(File::from_raw_fd(frames))
    }
}

#[cfg(windows)]
pub fn take() -> io::Result<File> {
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::Foundation::{
        CloseHandle, DuplicateHandle, DUPLICATE_SAME_ACCESS, FALSE, HANDLE,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, SetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: plain handle and descriptor calls on the process's own standard handles; the
    // duplicate is closed on failure and owned by the returned file otherwise.
    unsafe {
        let stdout = GetStdHandle(STD_OUTPUT_HANDLE);
        let mut frames: HANDLE = std::ptr::null_mut();
        let process = GetCurrentProcess();
        if DuplicateHandle(
            process,
            stdout,
            process,
            &mut frames,
            0,
            FALSE,
            DUPLICATE_SAME_ACCESS,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        // Libraries write through the C runtime's descriptor 1 as well as through the Win32
        // handle: both go to stderr from here on.
        // `_dup2` reports through errno, `SetStdHandle` through the last OS error.
        let redirected = if libc::dup2(2, 1) < 0 {
            Err(io::Error::other(
                "the C runtime's stdout could not be pointed at stderr",
            ))
        } else if SetStdHandle(STD_OUTPUT_HANDLE, GetStdHandle(STD_ERROR_HANDLE)) == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        };
        if let Err(error) = redirected {
            CloseHandle(frames);
            return Err(error);
        }
        Ok(File::from_raw_handle(frames as _))
    }
}
