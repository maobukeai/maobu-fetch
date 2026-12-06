use std::env;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER,
};
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD,
};
use windows::Win32::UI::Shell::{
    FileOpenDialog, IFileOpenDialog, ShellExecuteW, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS,
    SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug)]
pub struct LaunchConfig {
    pub mode: String, // "install" | "uninstall"
    pub version: String,
    pub inst_dir: String,
    pub auto_start: bool,
    pub desktop_shortcut: bool,
    pub worker_exe: String,
    pub existing_version: String,
    pub dark_mode: bool,
}

impl LaunchConfig {
    pub fn from_args() -> Self {
        let mut cfg = Self {
            mode: "install".to_string(),
            version: "0.10.34".to_string(),
            inst_dir: default_install_dir(),
            auto_start: true,
            desktop_shortcut: true,
            worker_exe: String::new(),
            existing_version: String::new(),
            dark_mode: detect_windows_dark_mode(),
        };

        let args: Vec<String> = env::args().skip(1).collect();
        let mut i = 0;
        while i < args.len() {
            let key = args[i].as_str();
            let val = args.get(i + 1).cloned().unwrap_or_default();
            match key {
                "--mode" => {
                    if val == "uninstall" || val == "install" {
                        cfg.mode = val;
                    }
                    i += 2;
                }
                "--version" => {
                    if !val.is_empty() {
                        cfg.version = val;
                    }
                    i += 2;
                }
                "--instdir" => {
                    if !val.is_empty() {
                        cfg.inst_dir = val;
                    }
                    i += 2;
                }
                "--autostart" => {
                    cfg.auto_start = val != "0";
                    i += 2;
                }
                "--desktop" => {
                    cfg.desktop_shortcut = val != "0";
                    i += 2;
                }
                "--worker" => {
                    cfg.worker_exe = val;
                    i += 2;
                }
                "--existing-version" => {
                    cfg.existing_version = val;
                    i += 2;
                }
                "--theme" => {
                    if val == "dark" {
                        cfg.dark_mode = true;
                    } else if val == "light" {
                        cfg.dark_mode = false;
                    }
                    i += 2;
                }
                _ => {
                    i += 1;
                }
            }
        }
        cfg
    }
}

fn default_install_dir() -> String {
    if let Ok(local) = env::var("LOCALAPPDATA") {
        format!("{local}\\Maobu Fetch")
    } else {
        r"C:\Program Files\Maobu Fetch".to_string()
    }
}

pub fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn detect_windows_dark_mode() -> bool {
    let subkey = to_wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let value = to_wide("AppsUseLightTheme");
    let mut data: u32 = 1;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(value.as_ptr()),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut data as *mut u32 as *mut std::ffi::c_void),
            Some(&mut size),
        )
    };
    status.is_ok() && data == 0
}

pub fn pick_install_folder(owner: HWND) -> Option<String> {
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let opts = dialog.GetOptions().ok()?;
        let _ = dialog.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
        let title = to_wide("选择 猫步下载器 安装目录");
        let _ = dialog.SetTitle(PCWSTR(title.as_ptr()));
        if dialog.Show(Some(owner)).is_err() {
            return None;
        }
        let item = dialog.GetResult().ok()?;
        let raw_pwstr: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let selected = raw_pwstr.to_string().ok();
        CoTaskMemFree(Some(raw_pwstr.0 as *const std::ffi::c_void));
        let path = selected?;
        let trimmed = path.trim_end_matches(['\\', '/']);
        if trimmed.is_empty() {
            return None;
        }
        if trimmed.to_ascii_lowercase().ends_with("maobu fetch") {
            Some(trimmed.to_string())
        } else {
            Some(format!("{trimmed}\\Maobu Fetch"))
        }
    }
}

pub fn launch_installed_app(inst_dir: &str) {
    let exe_path = Path::new(inst_dir).join("maobu-fetch.exe");
    if !exe_path.is_file() {
        return;
    }
    let verb = to_wide("open");
    let file = to_wide(&exe_path.to_string_lossy());
    let dir = to_wide(inst_dir);
    unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            PCWSTR(dir.as_ptr()),
            SW_SHOWNORMAL,
        );
    }
}

fn read_utf16le_lines(path: &Path) -> Vec<String> {
    let bytes = match fs::read(path) {
        Ok(b) if b.len() >= 2 => b,
        _ => return Vec::new(),
    };
    let slice = if bytes.starts_with(&[0xFF, 0xFE]) {
        &bytes[2..]
    } else {
        &bytes[..]
    };
    let units: Vec<u16> = slice
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&units)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

fn make_progress_file(prefix: &str) -> PathBuf {
    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    env::temp_dir().join(format!("maobu-{prefix}-{pid}-{nanos}.log"))
}

pub fn run_install_worker<F>(
    worker_exe: String,
    inst_dir: String,
    auto_start: bool,
    desktop_shortcut: bool,
    emit: F,
) where
    F: Fn(String) + Send + 'static,
{
    thread::spawn(move || {
        if worker_exe.trim().is_empty() || !Path::new(&worker_exe).is_file() {
            emit("error|未找到安装程序内核，请重新运行安装包。".to_string());
            return;
        }
        let progress_path = make_progress_file("install");
        let _ = fs::write(&progress_path, [0xFFu8, 0xFEu8]);

        let raw_args = format!(
            "/S /UIWORKER /AUTOSTART={} /DESKTOP={} /PROGRESS=\"{}\" /D={}",
            if auto_start { 1 } else { 0 },
            if desktop_shortcut { 1 } else { 0 },
            progress_path.display(),
            inst_dir.trim_end_matches('\\')
        );

        emit("progress|8|正在启动安装内核...".to_string());
        let mut child = match Command::new(&worker_exe)
            .raw_arg(&raw_args)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                let _ = fs::remove_file(&progress_path);
                emit(format!("error|无法启动安装内核：{e}"));
                return;
            }
        };

        let mut sent_count = 0usize;
        let mut saw_done = false;
        let deadline = Instant::now() + Duration::from_secs(180);

        loop {
            let lines = read_utf16le_lines(&progress_path);
            for line in lines.iter().skip(sent_count) {
                if let Some(rest) = line.strip_prefix("DONE|") {
                    saw_done = true;
                    if rest.starts_with('0') {
                        emit(format!("done|0|{inst_dir}"));
                    } else {
                        emit(format!("error|安装未完成（状态 {rest}）"));
                    }
                } else if let Some(msg) = line.strip_prefix("ERROR|") {
                    saw_done = true;
                    emit(format!("error|{msg}"));
                } else if let Some((pct, msg)) = line.split_once('|') {
                    emit(format!("progress|{pct}|{msg}"));
                }
            }
            sent_count = lines.len();
            if saw_done {
                break;
            }

            match child.try_wait() {
                Ok(Some(status)) => {
                    thread::sleep(Duration::from_millis(120));
                    let final_lines = read_utf16le_lines(&progress_path);
                    for line in final_lines.iter().skip(sent_count) {
                        if let Some((pct, msg)) = line.split_once('|') {
                            if pct == "DONE" {
                                saw_done = true;
                            } else if pct == "ERROR" {
                                saw_done = true;
                                emit(format!("error|{msg}"));
                            } else {
                                emit(format!("progress|{pct}|{msg}"));
                            }
                        }
                    }
                    if !saw_done {
                        if status.success() {
                            emit("progress|100|安装完成，已就绪。".to_string());
                            emit(format!("done|0|{inst_dir}"));
                        } else {
                            let code = status.code().unwrap_or(-1);
                            emit(format!("error|安装程序异常退出（退出码 {code}）"));
                        }
                    } else if status.success() {
                        emit(format!("done|0|{inst_dir}"));
                    }
                    break;
                }
                Ok(None) => {
                    if Instant::now() > deadline {
                        let _ = child.kill();
                        emit("error|安装超时，请关闭占用程序后重试。".to_string());
                        break;
                    }
                    thread::sleep(Duration::from_millis(80));
                }
                Err(e) => {
                    emit(format!("error|监控安装进程失败：{e}"));
                    break;
                }
            }
        }

        let _ = fs::remove_file(&progress_path);
    });
}

pub fn run_uninstall_worker<F>(worker_exe: String, delete_data: bool, emit: F)
where
    F: Fn(String) + Send + 'static,
{
    thread::spawn(move || {
        if worker_exe.trim().is_empty() || !Path::new(&worker_exe).is_file() {
            emit("error|未找到卸载程序内核，请从应用设置重试。".to_string());
            return;
        }
        let progress_path = make_progress_file("uninstall");
        let _ = fs::write(&progress_path, [0xFFu8, 0xFEu8]);

        let raw_args = format!(
            "/S /UIWORKER /DELETEDATA={} /PROGRESS=\"{}\"",
            if delete_data { 1 } else { 0 },
            progress_path.display()
        );

        emit("progress|10|正在启动卸载内核...".to_string());
        if let Err(e) = Command::new(&worker_exe)
            .raw_arg(&raw_args)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            let _ = fs::remove_file(&progress_path);
            emit(format!("error|无法启动卸载内核：{e}"));
            return;
        }

        let mut sent_count = 0usize;
        let deadline = Instant::now() + Duration::from_secs(90);

        loop {
            let lines = read_utf16le_lines(&progress_path);
            let mut finished = false;
            for line in lines.iter().skip(sent_count) {
                if let Some(rest) = line.strip_prefix("DONE|") {
                    finished = true;
                    if rest.starts_with('0') {
                        emit(format!("done|0|{}", if delete_data { 1 } else { 0 }));
                    } else {
                        emit(format!("error|卸载未完成（状态 {rest}）"));
                    }
                } else if let Some(msg) = line.strip_prefix("ERROR|") {
                    finished = true;
                    emit(format!("error|{msg}"));
                } else if let Some((pct, msg)) = line.split_once('|') {
                    emit(format!("progress|{pct}|{msg}"));
                }
            }
            sent_count = lines.len();
            if finished {
                break;
            }
            if Instant::now() > deadline {
                emit("error|卸载等待超时，请检查程序是否被占用。".to_string());
                break;
            }
            thread::sleep(Duration::from_millis(80));
        }

        let _ = fs::remove_file(&progress_path);
    });
}
