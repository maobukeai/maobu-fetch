use super::{
    check_cancelled, client, download, ensure_space_at, verify, AppHandle, AppSettings, MediaTools,
    ToolComponent, ToolPhase,
};
use std::fs::{self, File};
use std::future::Future;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use tokio_util::sync::CancellationToken;

pub(super) const VERSION: &str = "2.9.8";
const EXECUTABLE: &str = "deno.exe";
const ARCHIVE: &str = "deno.zip.download";

struct ReleaseAsset<'a> {
    target: &'static str,
    archive_bytes: u64,
    archive_sha256: &'a str,
    exe_bytes: u64,
    exe_sha256: &'a str,
}

// The archive hashes match both the release API and the corresponding
// .zip.sha256sum files. The separate upstream .sha256sum files cover deno.exe.
// https://github.com/denoland/deno/releases/tag/v2.9.8
const WINDOWS_X64: ReleaseAsset<'static> = ReleaseAsset {
    target: "x86_64-pc-windows-msvc",
    archive_bytes: 42_917_472,
    archive_sha256: "cba84b26e0df5ae7f74fc66b86a95b866872a86292ebd84fa1e959927edd93bf",
    exe_bytes: 98_081_568,
    exe_sha256: "924397800533d3eb0ed0c889b20ad70e18b970d93acd8135bc043f425e528266",
};
const WINDOWS_ARM64: ReleaseAsset<'static> = ReleaseAsset {
    target: "aarch64-pc-windows-msvc",
    archive_bytes: 41_163_152,
    archive_sha256: "b413b92b735b50c198e8fe3b85af1aa50e29d5f72e229aab701d132286e14cef",
    exe_bytes: 89_512_224,
    exe_sha256: "40d161bc35657cc7432a2e3832290922939cd63fddd29f66db2261d291e42478",
};

fn release_asset() -> Option<&'static ReleaseAsset<'static>> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some(&WINDOWS_X64),
        ("windows", "aarch64") => Some(&WINDOWS_ARM64),
        _ => None,
    }
}

pub(super) fn download_bytes() -> u64 {
    release_asset().map_or(0, |asset| asset.archive_bytes)
}

pub(super) fn install_bytes() -> u64 {
    release_asset().map_or(0, |asset| asset.exe_bytes)
}

pub(super) fn ensure_install_space(app: &AppHandle) -> Result<(), String> {
    let asset = release_asset().ok_or("当前系统没有可安装的 Deno 运行时")?;
    let root = tools_root(&crate::portable::resolve_data_dir(app), true)
        .map_err(|error| format!("无法准备 Deno 安装目录：{error}"))?;
    ensure_space_at(&root, asset.archive_bytes, asset.exe_bytes, " Deno ")
}

pub(crate) fn resolve_managed_deno(data_dir: &Path) -> Option<PathBuf> {
    let asset = release_asset()?;
    let path = version_directory(&tools_root(data_dir, false).ok()?, false)
        .ok()?
        .join(EXECUTABLE);
    let metadata = regular_file(&path).ok()??;
    (metadata.len() == asset.exe_bytes).then_some(path)
}

pub(crate) fn deno_cache_directory(data_dir: &Path) -> Result<PathBuf, String> {
    let directory = tools_root(data_dir, false)
        .and_then(|root| version_directory(&root, false))
        .and_then(|version| checked_directory(&version, "cache", true))
        .map_err(|error| format!("无法准备 Deno 运行缓存：{error}"))?;
    Ok(directory)
}

fn tools_root(data_dir: &Path, create: bool) -> io::Result<PathBuf> {
    checked_directory(&data_dir.canonicalize()?, "tools", create)
}

fn version_directory(root: &Path, create: bool) -> io::Result<PathBuf> {
    checked_directory(root, &format!("deno-{VERSION}"), create)
}

fn staging_directory(root: &Path, create: bool) -> io::Result<PathBuf> {
    checked_directory(root, &format!(".deno-{VERSION}.installing"), create)
}

fn checked_directory(parent: &Path, name: &str, create: bool) -> io::Result<PathBuf> {
    let path = parent.join(name);
    if create {
        match fs::create_dir(&path) {
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
            _ => {}
        }
    }
    let resolved = path.canonicalize()?;
    if resolved.is_dir()
        && resolved.parent() == Some(parent)
        && resolved
            .file_name()
            .is_some_and(|leaf| leaf.eq_ignore_ascii_case(name))
    {
        Ok(resolved)
    } else {
        Err(io::Error::other("Deno 组件目录指向了其他位置"))
    }
}

fn regular_file(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(Some(metadata)),
        Ok(_) => Err(io::Error::other("Deno 组件路径不是普通文件")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

impl MediaTools {
    pub(super) async fn install_deno(
        &self,
        app: &AppHandle,
        settings: &AppSettings,
        token: CancellationToken,
    ) -> Result<(), String> {
        let asset = release_asset().ok_or("当前系统没有可安装的 Deno 运行时")?;
        let root = tools_root(&crate::portable::resolve_data_dir(app), false)
            .map_err(|error| format!("无法打开 Deno 安装目录：{error}"))?;
        let client = client(settings)?;
        install_release(&client, asset, &root, &token, |phase, received| {
            self.set_operation(
                app,
                settings,
                ToolComponent::Deno,
                phase,
                received,
                asset.archive_bytes,
                None,
            )
        })
        .await
    }
}

async fn install_release<F, Fut>(
    client: &reqwest::Client,
    asset: &ReleaseAsset<'_>,
    root: &Path,
    token: &CancellationToken,
    update: F,
) -> Result<(), String>
where
    F: Fn(ToolPhase, u64) -> Fut,
    Fut: Future<Output = ()>,
{
    let staging = staging_directory(root, true)
        .map_err(|error| format!("无法准备 Deno 暂存目录：{error}"))?;
    let result = async {
        let archive = staging.join(ARCHIVE);
        let candidate = staging.join(EXECUTABLE);
        regular_file(&archive).map_err(|error| format!("无法读取 Deno 下载断点：{error}"))?;
        remove_file(&candidate)
            .await
            .map_err(|error| format!("无法清理上次安装的 Deno 临时文件：{error}"))?;
        // Use only the official release URL, reached through the user's configured proxy.
        let url = format!(
            "https://github.com/denoland/deno/releases/download/v{VERSION}/deno-{}.zip",
            asset.target
        );
        download(
            client,
            &url,
            &archive,
            token,
            Some(asset.archive_bytes),
            |received| update(ToolPhase::Downloading, received),
        )
        .await?;
        update(ToolPhase::Verifying, asset.archive_bytes).await;
        verify(&archive, asset.archive_sha256).await?;
        check_cancelled(token)?;
        update(ToolPhase::Extracting, asset.archive_bytes).await;
        prepare_executable(archive, candidate.clone(), asset, token).await?;
        let target = version_directory(root, true)
            .map_err(|error| format!("无法创建 Deno 版本目录：{error}"))?
            .join(EXECUTABLE);
        check_cancelled(token)?;
        crate::manager::replace_file_atomically(&candidate, &target).await
    }
    .await;
    let keep_partial = result
        .as_ref()
        .is_err_and(|error| error.starts_with("MEDIA_TOOLS_NETWORK:"));
    if !keep_partial {
        clear_staging(&staging)
            .await
            .map_err(|error| match result.as_ref() {
                Ok(()) => format!("Deno 已安装，但无法清理暂存文件：{error}"),
                Err(original) => format!("{original}。无法清理 Deno 暂存文件：{error}"),
            })?;
    }
    result
}

async fn prepare_executable(
    archive: PathBuf,
    candidate: PathBuf,
    asset: &ReleaseAsset<'_>,
    token: &CancellationToken,
) -> Result<(), String> {
    let expected_bytes = asset.exe_bytes;
    let output = candidate.clone();
    let extract_token = token.clone();
    tokio::task::spawn_blocking(move || {
        extract_executable(&archive, &output, expected_bytes, &extract_token)
    })
    .await
    .map_err(|error| format!("无法解压 Deno 运行时：{error}"))??;
    check_cancelled(token)?;
    verify(&candidate, asset.exe_sha256).await
}

fn extract_executable(
    archive: &Path,
    candidate: &Path,
    expected_bytes: u64,
    token: &CancellationToken,
) -> Result<(), String> {
    check_cancelled(token)?;
    let archive = File::open(archive).map_err(|error| format!("无法读取 Deno 压缩包：{error}"))?;
    let mut zip = zip::ZipArchive::new(archive)
        .map_err(|error| format!("MEDIA_TOOLS_ARCHIVE: 无法读取 Deno 压缩包：{error}"))?;
    if zip.len() != 1 {
        return Err("MEDIA_TOOLS_ARCHIVE: Deno 压缩包内文件数量不符".into());
    }
    let entry = zip
        .by_index(0)
        .map_err(|error| format!("MEDIA_TOOLS_ARCHIVE: 无法读取 Deno 程序：{error}"))?;
    if entry.name() != EXECUTABLE
        || entry.enclosed_name().as_deref() != Some(Path::new(EXECUTABLE))
        || !entry.is_file()
        || entry.is_symlink()
        || entry.size() != expected_bytes
    {
        return Err("MEDIA_TOOLS_ARCHIVE: Deno 程序文件路径、类型或长度不符".into());
    }
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(candidate)
        .map_err(|error| format!("无法创建 Deno 临时程序：{error}"))?;
    let mut bounded_entry = entry.take(expected_bytes + 1);
    let mut written = 0;
    let mut buffer = [0; 128 * 1024];
    loop {
        check_cancelled(token)?;
        let count = bounded_entry
            .read(&mut buffer)
            .map_err(|error| format!("MEDIA_TOOLS_ARCHIVE: 无法解压 Deno 程序：{error}"))?;
        if count == 0 {
            break;
        }
        written += count as u64;
        if written > expected_bytes {
            return Err("MEDIA_TOOLS_ARCHIVE: Deno 程序展开长度异常".into());
        }
        output
            .write_all(&buffer[..count])
            .map_err(|error| format!("无法写入 Deno 临时程序：{error}"))?;
    }
    if written != expected_bytes {
        return Err("MEDIA_TOOLS_ARCHIVE: Deno 程序展开长度不足".into());
    }
    Ok(())
}

async fn remove_file(path: &Path) -> io::Result<()> {
    match tokio::fs::remove_file(path).await {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

async fn clear_staging(staging: &Path) -> io::Result<()> {
    remove_file(&staging.join(ARCHIVE)).await?;
    remove_file(&staging.join(EXECUTABLE)).await?;
    match tokio::fs::remove_dir(staging).await {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(super) async fn uninstall(data_dir: &Path) -> Result<(), String> {
    let result = async {
        let Some(root) = if_present(tools_root(data_dir, false))? else {
            return Ok::<(), io::Error>(());
        };
        if let Some(staging) = if_present(staging_directory(&root, false))? {
            clear_staging(&staging).await?;
        }
        if let Some(directory) = if_present(version_directory(&root, false))? {
            remove_file(&directory.join(EXECUTABLE)).await?;
            if let Some(cache) = if_present(checked_directory(&directory, "cache", false))? {
                tokio::fs::remove_dir_all(cache).await?;
            }
            tokio::fs::remove_dir(directory).await?;
        }
        Ok(())
    }
    .await;
    result.map_err(|error| format!("无法移除 Deno 运行时或清理暂存文件：{error}"))
}

fn if_present<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests;
