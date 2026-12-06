use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn find_rc_exe() -> Option<PathBuf> {
    if let Ok(status) = Command::new("rc.exe").arg("/?").output() {
        if status.status.success() || !status.stdout.is_empty() || !status.stderr.is_empty() {
            return Some(PathBuf::from("rc.exe"));
        }
    }
    let kits_root = Path::new(r"C:\Program Files (x86)\Windows Kits\10\bin");
    if let Ok(entries) = fs::read_dir(kits_root) {
        let mut versions: Vec<PathBuf> = entries
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| p.is_dir())
            .collect();
        versions.sort();
        versions.reverse();
        for v in versions {
            let candidate = v.join("x64").join("rc.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn main() {
    println!("cargo:rerun-if-changed=../icons/icon.ico");
    println!("cargo:rerun-if-changed=src/ui.html");
    let out_dir = match env::var("OUT_DIR") {
        Ok(v) => PathBuf::from(v),
        Err(_) => return,
    };
    let ico_src = Path::new("../icons/icon.ico");
    if !ico_src.is_file() {
        return;
    }
    let ico_dst = out_dir.join("app.ico");
    if fs::copy(ico_src, &ico_dst).is_err() {
        return;
    }
    let rc_path = out_dir.join("setup-ui.rc");
    let res_path = out_dir.join("setup-ui.res");
    if fs::write(&rc_path, "1 ICON \"app.ico\"\r\n").is_err() {
        return;
    }
    if let Some(rc_exe) = find_rc_exe() {
        if let Ok(status) = Command::new(rc_exe)
            .arg("/nologo")
            .arg("/fo")
            .arg(&res_path)
            .arg(&rc_path)
            .status()
        {
            if status.success() && res_path.is_file() {
                println!("cargo:rustc-link-arg={}", res_path.display());
            }
        }
    }
}
