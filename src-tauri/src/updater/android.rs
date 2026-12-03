//! Android APK 更新资产识别、ABI 精准匹配与 4 段版本号比较（与桌面端同源）。

use crate::models::{UpdateAssetInfo, UpdateInfo};
use std::cmp::Ordering;

/// 解析最多 4 段版本号（如 `0.10.29` → `[0,10,29,0]`，`v0.10.29.2` → `[0,10,29,2]`）。
pub fn parse_android_version_parts(version: &str) -> [u32; 4] {
    let cleaned = super::strip_leading_v(version);
    let mut parts = [0u32; 4];
    for (idx, segment) in cleaned.split('.').take(4).enumerate() {
        let digits: String = segment.chars().take_while(|c| c.is_ascii_digit()).collect();
        parts[idx] = digits.parse::<u32>().unwrap_or(0);
    }
    parts
}

/// 比较 Android 版本号（支持 3 段 semver 与 4 段 `major.minor.patch.androidRevision`）。
pub fn compare_android_version(a: &str, b: &str) -> Ordering {
    let ap = parse_android_version_parts(a);
    let bp = parse_android_version_parts(b);
    ap.cmp(&bp)
}

/// 判断资产名是否为猫步下载器官方 Android APK，排除正文误报的无关 `.apk`。
pub fn is_maobu_android_apk(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".apk")
        && lower.contains("maobu")
        && (lower.contains("android") || lower.contains("fetch"))
}

/// 从 APK 文件名提取版本号（如 `maobu-fetch-android-v0.10.29.2-arm64-v8a.apk` → `0.10.29.2`）。
pub fn extract_apk_version(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    let stem = lower.strip_suffix(".apk")?;
    let marker = "-v";
    let start = stem.find(marker)? + marker.len();
    let rest = &stem[start..];
    let ver: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let trimmed = ver.trim_matches('.');
    if trimmed.split('.').count() >= 3 && trimmed.chars().next().is_some_and(|c| c.is_ascii_digit())
    {
        Some(trimmed.to_owned())
    } else {
        None
    }
}

/// 识别 APK 文件名标注的目标 ABI；无 ABI 后缀或标注 `universal` 返回 `None`（通用包）。
pub fn detect_apk_abi(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    if lower.contains("arm64-v8a") || lower.contains("arm64") {
        Some("arm64-v8a")
    } else if lower.contains("x86_64") {
        Some("x86_64")
    } else if lower.contains("armeabi-v7a") {
        Some("armeabi-v7a")
    } else if lower.contains("-x86.") || lower.contains("_x86.") {
        Some("x86")
    } else {
        None
    }
}

/// 按当前设备 ABI 从资产列表中精准匹配 Android APK：
/// 1. 优先匹配当前 ABI 专属包（如 `arm64-v8a` / `x86_64`）；
/// 2. 次选无 ABI 后缀或 `universal` 通用包；
/// 3. 绝不回退到不兼容 ABI 的安装包；同优先级优先携带官方 SHA-256 的条目。
pub fn select_android_apk<'a>(
    assets: &'a [UpdateAssetInfo],
    abi: &str,
) -> Option<&'a UpdateAssetInfo> {
    let target_abi = abi.trim().to_ascii_lowercase();
    let mut best: Option<(i32, &'a UpdateAssetInfo)> = None;
    for asset in assets {
        if !is_maobu_android_apk(&asset.name) {
            continue;
        }
        let asset_abi = detect_apk_abi(&asset.name);
        let mut score = match asset_abi {
            Some(found) if !target_abi.is_empty() && found == target_abi => 100,
            Some(_) => continue, // 跳过不兼容 ABI
            None => 50,          // 通用 APK 兜底
        };
        if asset.sha256.is_some() {
            score += 10;
        }
        if best.is_none_or(|(prev, _)| score > prev) {
            best = Some((score, asset));
        }
    }
    best.map(|(_, asset)| asset)
}

/// 计算面向 Android 端的有效目标版本号：只要选中的 APK 文件名携带明确版本号，
/// 始终以 APK 自身版本号为准（避免复用高版本桌面端 Tag 导致手机端误报更新）；
/// 仅当 APK 文件名未含版本号时回退到 Release Tag。
pub fn effective_android_version(
    latest: &UpdateInfo,
    selected_apk: Option<&UpdateAssetInfo>,
) -> String {
    if let Some(apk) = selected_apk {
        if let Some(apk_ver) = extract_apk_version(&apk.name) {
            return apk_ver;
        }
    }
    latest.version.clone()
}

/// 从多条 Release 中筛选出包含兼容当前设备 ABI 的 Android APK 的最新版本记录，
/// 自动跳过仅包含桌面端安装包的 Release；当所有 Release 均无兼容 APK 时返回 `None`。
pub fn select_latest_android_release<'a>(
    releases: &'a [UpdateInfo],
    abi: &str,
) -> Option<(&'a UpdateInfo, &'a UpdateAssetInfo, String)> {
    let mut best: Option<(&'a UpdateInfo, &'a UpdateAssetInfo, String)> = None;
    for release in releases {
        let Some(apk) = select_android_apk(&release.assets, abi) else {
            continue;
        };
        let version = effective_android_version(release, Some(apk));
        let replace = match &best {
            None => true,
            Some((_, _, best_ver)) => {
                compare_android_version(&version, best_ver) == Ordering::Greater
            }
        };
        if replace {
            best = Some((release, apk, version));
        }
    }
    best
}

/// 基于多条 Release 判断 Android 端是否真正存在更高版本的可用 APK 更新。
pub fn has_android_update(current: &str, releases: &[UpdateInfo], abi: &str) -> bool {
    select_latest_android_release(releases, abi).is_some_and(|(_, _, effective)| {
        compare_android_version(&effective, current) == Ordering::Greater
    })
}

/// 若 GitHub API 资产未带 `digest` 字段，从发布说明校验表补齐对应文件的 64 位 SHA-256。
pub fn backfill_asset_sha256_from_notes(release_notes: &str, assets: &mut [UpdateAssetInfo]) {
    if release_notes.is_empty() {
        return;
    }
    let lower_notes = release_notes.to_ascii_lowercase();
    for asset in assets {
        if asset.sha256.is_none() {
            asset.sha256 =
                super::find_sha256_near_name(&lower_notes, &asset.name.to_ascii_lowercase());
        }
    }
}

/// 从 Atom Feed 解码后的发布说明中提取 Android APK 资产及表内 SHA-256（403 限流降级通道）。
pub fn append_android_assets_from_feed(
    version: &str,
    content: &str,
    assets: &mut Vec<UpdateAssetInfo>,
) {
    let lower_content = content.to_ascii_lowercase();
    let apk_candidates = super::extract_all_filenames_by_extension(content, ".apk");
    for apk_name in apk_candidates {
        if !is_maobu_android_apk(&apk_name) {
            continue;
        }
        if assets
            .iter()
            .any(|existing| existing.name.eq_ignore_ascii_case(&apk_name))
        {
            continue;
        }
        let download_url = format!(
            "https://github.com/{}/{}/releases/download/v{}/{}",
            super::GITHUB_OWNER,
            super::GITHUB_REPO,
            version,
            apk_name
        );
        let sha256 = super::find_sha256_near_name(&lower_content, &apk_name.to_ascii_lowercase());
        assets.push(UpdateAssetInfo {
            name: apk_name,
            url: download_url,
            size: 0,
            sha256,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn android_version_compare_handles_three_and_four_segments() {
        assert_eq!(
            compare_android_version("0.10.29.3", "0.10.29.2"),
            Ordering::Greater
        );
        assert_eq!(
            compare_android_version("0.10.30", "0.10.29.9"),
            Ordering::Greater
        );
        assert_eq!(
            compare_android_version("v0.10.29.2", "0.10.29.2"),
            Ordering::Equal
        );
        assert_eq!(
            compare_android_version("0.10.29", "0.10.29.1"),
            Ordering::Less
        );
    }

    #[test]
    fn select_android_apk_prefers_exact_abi_then_universal_and_rejects_mismatch() {
        let arm = UpdateAssetInfo {
            name: "maobu-fetch-android-v0.10.30.1-arm64-v8a.apk".into(),
            url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.30/arm.apk"
                .into(),
            size: 38_000_000,
            sha256: Some("a".repeat(64)),
        };
        let x64 = UpdateAssetInfo {
            name: "maobu-fetch-android-v0.10.30.1-x86_64.apk".into(),
            url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.30/x64.apk"
                .into(),
            size: 40_000_000,
            sha256: Some("b".repeat(64)),
        };
        let uni = UpdateAssetInfo {
            name: "maobu-fetch-android-v0.10.30.1.apk".into(),
            url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.30/uni.apk"
                .into(),
            size: 72_000_000,
            sha256: Some("c".repeat(64)),
        };
        let decoy = UpdateAssetInfo {
            name: "sample-demo.apk".into(),
            url: "https://example.com/sample-demo.apk".into(),
            size: 100,
            sha256: Some("d".repeat(64)),
        };

        let all = vec![decoy.clone(), uni.clone(), x64.clone(), arm.clone()];
        assert_eq!(
            select_android_apk(&all, "arm64-v8a").map(|a| a.name.as_str()),
            Some(arm.name.as_str())
        );
        assert_eq!(
            select_android_apk(&all, "x86_64").map(|a| a.name.as_str()),
            Some(x64.name.as_str())
        );
        assert_eq!(
            select_android_apk(&all, "armeabi-v7a").map(|a| a.name.as_str()),
            Some(uni.name.as_str())
        );
        // 仅有 x86_64 与干扰 APK 时，arm64-v8a 不得误选不兼容包
        assert!(select_android_apk(&[decoy, x64], "arm64-v8a").is_none());
    }

    #[test]
    fn parse_release_backfills_apk_sha256_from_markdown_table() {
        let arm_sha = "30da553eaf26fe1fb4017a0050dbddc90c96b59d79d99df799e2f0e9c306eedd";
        let payload = json!({
            "tag_name": "v0.10.30",
            "published_at": "2026-11-29T07:00:00Z",
            "html_url": "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30",
            "body": format!("| `maobu-fetch-android-v0.10.30.2-arm64-v8a.apk` | 36.9 MB | `{arm_sha}` |"),
            "assets": [{
                "name": "maobu-fetch-android-v0.10.30.2-arm64-v8a.apk",
                "browser_download_url": "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.30/maobu-fetch-android-v0.10.30.2-arm64-v8a.apk",
                "size": 38685131
            }]
        });
        let info = super::super::parse_release(&payload).expect("release 应解析成功");
        let picked = select_android_apk(&info.assets, "arm64-v8a").expect("应匹配 arm64 APK");
        assert_eq!(picked.sha256.as_deref(), Some(arm_sha));
        assert_eq!(effective_android_version(&info, Some(picked)), "0.10.30.2");
    }

    #[test]
    fn atom_feed_extracts_android_apks_and_ignores_decoy_filenames() {
        let arm_sha = "30da553eaf26fe1fb4017a0050dbddc90c96b59d79d99df799e2f0e9c306eedd";
        let x64_sha = "df8a49123f769bcaa0924ad840a0f25cb956d5ae574dfb549d3525039355cb54";
        let xml = format!(
            r#"<feed><entry>
            <link rel="alternate" href="https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30"/>
            <updated>2026-11-29T07:00:00Z</updated>
            <content type="html">&lt;p&gt;请勿下载测试包 fake.apk 或 M8.zip&lt;/p&gt;
            &lt;table&gt;
            &lt;tr&gt;&lt;td&gt;&lt;code&gt;maobu-fetch-android-v0.10.30.1-arm64-v8a.apk&lt;/code&gt;&lt;/td&gt;&lt;td&gt;&lt;code&gt;{arm_sha}&lt;/code&gt;&lt;/td&gt;&lt;/tr&gt;
            &lt;tr&gt;&lt;td&gt;&lt;code&gt;maobu-fetch-android-v0.10.30.1-x86_64.apk&lt;/code&gt;&lt;/td&gt;&lt;td&gt;&lt;code&gt;{x64_sha}&lt;/code&gt;&lt;/td&gt;&lt;/tr&gt;
            &lt;/table&gt;</content>
            </entry></feed>"#
        );
        let info = super::super::parse_atom_feed(&xml).expect("Atom Feed 应解析成功");
        let arm = select_android_apk(&info.assets, "arm64-v8a").expect("应识别 arm64 APK");
        assert_eq!(arm.sha256.as_deref(), Some(arm_sha));
        assert!(arm
            .url
            .ends_with("/v0.10.30/maobu-fetch-android-v0.10.30.1-arm64-v8a.apk"));
        let x64 = select_android_apk(&info.assets, "x86_64").expect("应识别 x86_64 APK");
        assert_eq!(x64.sha256.as_deref(), Some(x64_sha));
        assert!(!info.assets.iter().any(|a| a.name == "fake.apk"));
    }

    #[test]
    fn desktop_only_newer_release_does_not_trigger_mobile_update() {
        let desktop_only = UpdateInfo {
            version: "0.10.30".into(),
            release_date: "2026-12-03T10:00:00Z".into(),
            download_url: "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30".into(),
            sha256: None,
            release_notes: "Desktop hotfix".into(),
            assets: vec![
                UpdateAssetInfo {
                    name: "Maobu.Fetch_0.10.30_x64-setup.exe".into(),
                    url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.30/setup.exe".into(),
                    size: 18_000_000,
                    sha256: Some("1".repeat(64)),
                },
                UpdateAssetInfo {
                    name: "extension.zip".into(),
                    url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.30/extension.zip".into(),
                    size: 120_000,
                    sha256: Some("2".repeat(64)),
                },
            ],
        };
        let android_release = UpdateInfo {
            version: "0.10.29".into(),
            release_date: "2026-11-29T07:00:00Z".into(),
            download_url: "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.29".into(),
            sha256: None,
            release_notes: "Android build".into(),
            assets: vec![UpdateAssetInfo {
                name: "maobu-fetch-android-v0.10.29.2-arm64-v8a.apk".into(),
                url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.29/app.apk".into(),
                size: 38_000_000,
                sha256: Some("3".repeat(64)),
            }],
        };
        let releases = [desktop_only, android_release];

        let (picked_rel, picked_apk, ver) =
            select_latest_android_release(&releases, "arm64-v8a").expect("应回落匹配含 APK 的版本");
        assert_eq!(picked_rel.version, "0.10.29");
        assert_eq!(picked_apk.name, "maobu-fetch-android-v0.10.29.2-arm64-v8a.apk");
        assert_eq!(ver, "0.10.29.2");
        assert!(!has_android_update("0.10.29.2", &releases, "arm64-v8a"));
        assert!(has_android_update("0.10.28.1", &releases, "arm64-v8a"));
        assert!(!has_android_update("0.10.29.2", &releases, "x86_64"));
    }

    #[test]
    fn atom_feed_multi_entry_skips_desktop_only_latest_and_picks_android_release() {
        let arm_sha = "30da553eaf26fe1fb4017a0050dbddc90c96b59d79d99df799e2f0e9c306eedd";
        let xml = format!(
            r#"<feed>
            <entry>
              <link rel="alternate" href="https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30"/>
              <updated>2026-12-03T10:00:00Z</updated>
              <content type="html">&lt;p&gt;仅桌面端发布&lt;/p&gt;
              &lt;p&gt;Maobu.Fetch_0.10.30_x64-setup.exe&lt;/p&gt;</content>
            </entry>
            <entry>
              <link rel="alternate" href="https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.29"/>
              <updated>2026-11-29T07:00:00Z</updated>
              <content type="html">&lt;table&gt;
              &lt;tr&gt;&lt;td&gt;&lt;code&gt;maobu-fetch-android-v0.10.29.2-arm64-v8a.apk&lt;/code&gt;&lt;/td&gt;&lt;td&gt;&lt;code&gt;{arm_sha}&lt;/code&gt;&lt;/td&gt;&lt;/tr&gt;
              &lt;/table&gt;</content>
            </entry>
            </feed>"#
        );
        let entries = super::super::parse_atom_feed_entries(&xml);
        assert_eq!(entries.len(), 2);
        let (rel, apk, ver) = select_latest_android_release(&entries, "arm64-v8a")
            .expect("Atom 降级通道应跳过仅桌面端版本并选出含 Android APK 的条目");
        assert_eq!(rel.version, "0.10.29");
        assert_eq!(apk.sha256.as_deref(), Some(arm_sha));
        assert_eq!(ver, "0.10.29.2");
        assert!(!has_android_update("0.10.29.2", &entries, "arm64-v8a"));
    }
}
