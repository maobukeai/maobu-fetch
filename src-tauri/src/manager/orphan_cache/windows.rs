use super::{temp_layout, FileStamp};
use std::{
    fs::{File, OpenOptions},
    io,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfo, SetFileInformationByHandle, DELETE, FILE_DISPOSITION_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

fn lock_directory(path: &Path) -> io::Result<File> {
    let handle = OpenOptions::new()
        .access_mode(FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let metadata = handle.metadata()?;
    if !metadata.is_dir() || temp_layout::redirected(&metadata) {
        return Err(io::Error::other("目录已变化"));
    }
    Ok(handle)
}

pub(super) fn lock_directories(directory: &Path) -> Result<Vec<File>, String> {
    let root = directory.parent().ok_or("缓存目录无效")?;
    let destination = root.parent().ok_or("下载目录无效")?;
    // Denying delete sharing pins the directories until the checked files have been removed.
    [destination, root, directory]
        .into_iter()
        .map(lock_directory)
        .collect::<io::Result<_>>()
        .map_err(|error| format!("无法锁定下载缓存目录，请重新检查：{error}"))
}

pub(super) fn remove_file(directory: &Path, expected: &FileStamp) -> io::Result<()> {
    let handle = OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(directory.join(&expected.name))?;
    if FileStamp::from_metadata(expected.name.clone(), &handle.metadata()?).as_ref()
        != Some(expected)
    {
        return Err(io::Error::other("分片已变化"));
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: 1 };
    // The owned, exclusively opened handle identifies the checked file for its whole lifetime.
    let marked = unsafe {
        SetFileInformationByHandle(
            handle.as_raw_handle(),
            FileDispositionInfo,
            std::ptr::from_ref(&disposition).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
    if marked == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn directory_handle_blocks_a_competing_delete_open() {
    use windows_sys::Win32::{
        Foundation::ERROR_SHARING_VIOLATION, Storage::FileSystem::FILE_SHARE_DELETE,
    };

    let directory = tempfile::tempdir().unwrap();
    let _pinned = lock_directory(directory.path()).unwrap();
    let delete = OpenOptions::new()
        .access_mode(DELETE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(directory.path())
        .unwrap_err();
    assert_eq!(delete.raw_os_error(), Some(ERROR_SHARING_VIOLATION as i32));
}
