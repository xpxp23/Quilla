//! No check-then-rename: even if another window creates a destination after
//! inspection it must win. Treat directories as handles, not trusted strings.
use std::fs::{self, File};
use std::io;
use std::path::{Component, Path};

#[cfg(target_os = "linux")]
use rustix::fs::{mkdirat, openat, renameat_with, Mode, OFlags, RenameFlags};
#[cfg(windows)]
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    MoveFileW, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

pub(super) fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return true; // Includes directory junctions, not just symbolic links.
    }
    metadata.file_type().is_symlink()
}

pub(super) struct Folder {
    #[cfg(target_os = "linux")]
    current: File,
    #[cfg(not(target_os = "linux"))]
    path: std::path::PathBuf,
    #[cfg(windows)]
    _guards: Vec<File>,
}

impl Folder {
    // 'root' is the canonical workspace. Never follow a link in the original
    // relative path, the quarantine tree or a newly recreated subdirectory.
    pub(super) fn open(root: &Path, relative: &Path, create: bool) -> io::Result<Self> {
        #[cfg(target_os = "linux")]
        let flags = OFlags::PATH | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        #[cfg(target_os = "linux")]
        let mut current = File::from(rustix::fs::open(root, flags, Mode::empty())?);
        #[cfg(not(target_os = "linux"))]
        let mut path = root.to_owned();
        #[cfg(windows)]
        let mut guards = vec![pin_directory(root)?];

        for part in relative.components() {
            let Component::Normal(name) = part else {
                return Err(io::Error::other("无效的图片目录"));
            };
            #[cfg(target_os = "linux")]
            {
                if create {
                    match mkdirat(&current, name, Mode::RWXU) {
                        Ok(()) | Err(rustix::io::Errno::EXIST) => {}
                        Err(e) => return Err(e.into()),
                    }
                }
                current = File::from(openat(&current, name, flags, Mode::empty())?);
            }
            #[cfg(not(target_os = "linux"))]
            {
                path.push(name);
                if create {
                    if let Err(err) = fs::create_dir(&path) {
                        if err.kind() != io::ErrorKind::AlreadyExists {
                            return Err(err);
                        }
                    }
                }
                #[cfg(windows)]
                guards.push(pin_directory(&path)?);
                let meta = fs::symlink_metadata(&path)?;
                if is_link(&meta) || !meta.is_dir() {
                    return Err(io::Error::other("目录含有链接或同名文件"));
                }
            }
        }
        Ok(Self {
            #[cfg(target_os = "linux")]
            current,
            #[cfg(not(target_os = "linux"))]
            path,
            #[cfg(windows)]
            _guards: guards,
        })
    }

    pub(super) fn image(&self, name: &std::ffi::OsStr) -> io::Result<File> {
        #[cfg(target_os = "linux")]
        let file = File::from(openat(
            &self.current,
            name,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )?);
        #[cfg(not(target_os = "linux"))]
        let file = {
            let path = self.path.join(name);
            if is_link(&fs::symlink_metadata(&path)?) {
                return Err(io::Error::other("不能操作图片链接"));
            }
            let mut opts = fs::OpenOptions::new();
            #[cfg(windows)]
            opts.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
            opts.read(true).open(path)?
        };
        let meta = file.metadata()?;
        if !meta.is_file() || is_link(&meta) {
            return Err(io::Error::other("不是普通图片文件"));
        }
        Ok(file)
    }

    pub(super) fn move_to(&self, name: &std::ffi::OsStr, dest: &Self) -> io::Result<()> {
        #[cfg(target_os = "linux")]
        {
            renameat_with(
                &self.current,
                name,
                &dest.current,
                name,
                RenameFlags::NOREPLACE,
            )?;
            Ok(())
        }
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            let wide = |dir: &Self| {
                dir.path
                    .join(name)
                    .as_os_str()
                    .encode_wide()
                    .chain([0])
                    .collect::<Vec<_>>()
            };
            let (source, target) = (wide(self), wide(dest));
            // SAFETY: both buffers are NUL-terminated and live for this call.
            // MoveFileW fails on an existing target, unlike std::fs::rename.
            if unsafe { MoveFileW(source.as_ptr(), target.as_ptr()) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
        #[cfg(not(any(target_os = "linux", windows)))]
        {
            let source = self.path.join(name);
            fs::hard_link(&source, dest.path.join(name))?;
            fs::remove_file(source)
        }
    }
}

#[cfg(windows)]
fn pin_directory(path: &Path) -> io::Result<File> {
    // Omit FILE_SHARE_DELETE so the checked directories cannot be replaced.
    let dir = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = dir.metadata()?;
    if !meta.is_dir() || is_link(&meta) {
        return Err(io::Error::other("不能使用重解析目录"));
    }
    Ok(dir)
}
