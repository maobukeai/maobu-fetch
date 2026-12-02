//! Enable an existing supported runtime for the official yt-dlp installation.
use super::process;
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::Duration;
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

pub(super) async fn enable(
    command: &mut Command,
    tool: &Path,
    data_dir: &Path,
    cancel: &CancellationToken,
) -> Result<(), String> {
    command
        .env("DENO_NO_UPDATE_CHECK", "1")
        .env_remove("DENO_V8_FLAGS");
    let mut check = crate::media_tools::create_hidden_tokio_command(tool);
    check.args(["--ignore-config", "--version"]);
    let version = process::capture(&mut check, cancel, Duration::from_secs(4), 4096).await;
    if cancel.is_cancelled() {
        return Err("任务已暂停".into());
    }
    if !version.is_ok_and(|output| output.status.success() && supports_js_options(&output.stdout)) {
        return Ok(());
    }
    command.arg("--no-remote-components");
    if let Some(deno) = crate::media_tools::resolve_managed_deno(data_dir) {
        command.env(
            "DENO_DIR",
            crate::media_tools::deno_cache_directory(data_dir)?,
        );
        add_runtime(command, "deno:", &deno);
    } else if let Some(node) = local_node() {
        command.env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
        add_runtime(command, "node:", &node);
    }
    Ok(())
}

fn add_runtime(command: &mut Command, name: &str, path: &Path) {
    let mut runtime = OsString::from(name);
    runtime.push(path);
    command.arg("--js-runtimes").arg(runtime);
}

fn supports_js_options(output: &[u8]) -> bool {
    std::str::from_utf8(output).is_ok_and(|version| {
        let version = version.trim();
        version.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && crate::updater::version_compare(version, "2025.11.12").is_ge()
    })
}

fn local_node() -> Option<PathBuf> {
    let preferred = ["ProgramW6432", "ProgramFiles"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join("nodejs"));
    let paths = std::env::var_os("PATH");
    let configured = paths.iter().flat_map(std::env::split_paths);
    preferred
        .chain(configured)
        .filter(|directory| local_absolute(directory))
        .map(|directory| directory.join("node.exe"))
        .filter_map(|file| file.canonicalize().ok())
        .find(|file| local_absolute(file) && file.is_file())
}

fn local_absolute(path: &Path) -> bool {
    path.is_absolute()
        && matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_pre_ejs_components_compatible() {
        assert!(supports_js_options(b"2025.11.12\r\n"));
        assert!(supports_js_options(b"2026.11.23\n"));
        assert!(!supports_js_options(b"2025.10.01\n"));
        assert!(!supports_js_options(b"unknown"));
    }

    #[test]
    #[cfg(windows)]
    fn runtime_lookup_ignores_relative_and_network_paths() {
        assert!(local_absolute(Path::new(r"C:\Program Files\nodejs")));
        assert!(local_absolute(Path::new(
            r"\\?\C:\Program Files\nodejs\node.exe"
        )));
        assert!(!local_absolute(Path::new(r".\test\node.exe")));
        assert!(!local_absolute(Path::new(r"\\example.test\bin\node.exe")));
    }
}
