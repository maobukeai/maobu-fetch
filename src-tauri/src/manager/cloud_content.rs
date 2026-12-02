//! Keep cloud login and verification pages out of published downloads.
use super::DownloadTask;
use reqwest::{header::CONTENT_TYPE, Response};
use std::path::Path;

#[cfg(not(target_os = "android"))]
const HTML_FILE_ERROR: &str = "MEDIA_PROBE_ERROR:蓝奏云将响应标记为 HTML 网页，与所选文件类型不符，可能是中间页或验证页。已停止下载，未发布完成文件；已有文件和分片已保留。请在浏览器打开分享，再通过猫步下载器扩展接管真正的文件下载。";
#[cfg(target_os = "android")]
const HTML_FILE_ERROR: &str = "MEDIA_PROBE_ERROR:蓝奏云返回了网页。已停止下载并保留已有分片。请回到官方分享页重新选择文件下载。";
const BAIDU_FILE_ERROR: &str = "MEDIA_PROBE_ERROR:百度网盘返回的响应无法确认是文件。已保留临时文件，请回到分享页重新下载。";
const TELEGRAM_FILE_ERROR: &str = "MEDIA_PROBE_ERROR: Telegram 返回的响应无法确认为附件。已保留临时文件，请重新解析原消息。";

pub(super) fn is_baidu_browser_download(task: &DownloadTask) -> bool {
    task.source == "browser"
        && task.media.is_none()
        && url::Url::parse(&task.url)
            .is_ok_and(|url| crate::baidupan::is_browser_download_target(&url))
}

fn requires_binary(task: &DownloadTask) -> bool {
    if !task.source.eq_ignore_ascii_case("lanzou") {
        return false;
    }
    let extension = Path::new(&task.file_name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    matches!(
        extension.as_str(),
        "exe"
            | "msi"
            | "msix"
            | "msixbundle"
            | "appx"
            | "appxbundle"
            | "zip"
            | "7z"
            | "rar"
            | "tar"
            | "gz"
            | "tgz"
            | "bz2"
            | "xz"
            | "zst"
            | "iso"
            | "img"
            | "bin"
            | "apk"
            | "dmg"
            | "pkg"
            | "mp4"
            | "m4v"
            | "mkv"
            | "webm"
            | "mov"
            | "avi"
            | "flv"
            | "wmv"
            | "ts"
            | "m2ts"
            | "mpeg"
            | "mpg"
            | "mp3"
            | "m4a"
            | "aac"
            | "flac"
            | "wav"
            | "ogg"
            | "opus"
            | "pdf"
            | "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "bmp"
            | "tif"
            | "tiff"
            | "ico"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
    )
}

pub(super) fn validate_response(task: &DownloadTask, response: &Response) -> Result<(), String> {
    ResponsePolicy::for_task(task).validate(response)
}

#[derive(Clone, Copy)]
pub(super) enum ResponsePolicy {
    Default,
    LanzouBinary,
    BaiduBrowser,
    TelegramFile,
    QuarkFile,
}

impl ResponsePolicy {
    pub(super) fn for_task(task: &DownloadTask) -> Self {
        if task.source == "telegram" {
            Self::TelegramFile
        } else if super::cloud_refresh::quark_details(task).is_some() {
            Self::QuarkFile
        } else if is_baidu_browser_download(task) {
            Self::BaiduBrowser
        } else if requires_binary(task) {
            Self::LanzouBinary
        } else {
            Self::Default
        }
    }

    pub(super) fn validate(self, response: &Response) -> Result<(), String> {
        match self {
            Self::LanzouBinary => validate_binary_response(true, response),
            Self::QuarkFile if matches!(response.status().as_u16(), 401 | 403 | 404 | 410 | 412) => {
                Err(format!("{}夸克下载地址返回 HTTP {}", super::CLOUD_LINK_DEAD_PREFIX, response.status().as_u16()))
            }
            Self::TelegramFile if response.status().is_success() => {
                let mime = response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok());
                if crate::media_platforms::telegram::media(response.url())
                    && mime.is_some_and(crate::media_platforms::telegram::download_mime)
                {
                    return Ok(());
                }
                Err(TELEGRAM_FILE_ERROR.into())
            }
            Self::BaiduBrowser if response.status().is_success() => {
                let mime = response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok());
                if mime.is_some_and(crate::baidupan::is_browser_download_content_type) {
                    return Ok(());
                }
                Err(BAIDU_FILE_ERROR.into())
            }
            _ => Ok(()),
        }
    }
}

fn validate_binary_response(
    expected_binary: bool,
    response: &Response,
) -> Result<(), String> {
    if !expected_binary || !response.status().is_success() {
        return Ok(());
    }
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim);
    if mime.is_some_and(|value| {
        value.eq_ignore_ascii_case("text/html")
            || value.eq_ignore_ascii_case("application/xhtml+xml")
    }) {
        return Err(HTML_FILE_ERROR.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::ResponseBuilderExt;

    fn task(source: &str, name: &str) -> DownloadTask {
        let mut task = super::super::tests::test_task(
            Path::new("unused"),
            name,
            super::super::CollisionPolicy::Rename,
        );
        task.source = source.into();
        task
    }
    fn response(status: u16, mime: Option<&str>) -> Response {
        let mut builder = axum::http::Response::builder().status(status);
        if let Some(mime) = mime {
            builder = builder.header(CONTENT_TYPE, mime);
        }
        builder
            .body(reqwest::Body::from("<html>intermediate page</html>"))
            .unwrap()
            .into()
    }

    #[test]
    fn expiry_status_only_requests_refresh_for_selected_quark_files() {
        let mut task = task("quark", "file.zip");
        let denied = response(412, None);
        assert!(validate_response(&task, &denied).is_ok());
        task.cloud_refresh = Some(crate::models::CloudRefreshMeta {
            platform: "quark".into(),
            quark: Some(Default::default()),
            ..Default::default()
        });
        assert!(validate_response(&task, &denied).unwrap_err().starts_with(super::super::CLOUD_LINK_DEAD_PREFIX));
        assert!(validate_response(&task, &response(429, None)).is_ok());
        assert!(validate_response(&task, &response(500, None)).is_ok());
    }

    #[test]
    fn telegram_attachment_policy_requires_first_party_mp4_even_for_range_responses() {
        let response = |url: &str, mime: &str| -> Response {
            axum::http::Response::builder()
                .status(206)
                .header(CONTENT_TYPE, mime)
                .url(url::Url::parse(url).unwrap())
                .body(reqwest::Body::from("fixture"))
                .unwrap()
                .into()
        };
        let task = task("telegram", "original.mp4");
        let official = "https://cdn4.telesco.pe/file/original.mp4?token=fixture";
        assert!(validate_response(&task, &response(official, "video/mp4")).is_ok());
        assert!(validate_response(&task, &response(official, "text/html")).is_err());
        assert!(validate_response(&task, &response("https://untrusted.invalid/file.mp4", "video/mp4")).is_err());
    }

    #[test]
    fn selected_lanzou_binary_types_reject_html_including_case_and_mime_parameters() {
        for name in [
            "archive.7z.exe",
            "archive.tar.gz",
            "MOVIE.MP4",
            "music.flac",
            "image.png",
            "report.pdf",
        ] {
            for mime in [
                "text/html",
                "Text/Html; charset=UTF-8",
                " application/xhtml+xml ; charset=utf-8",
            ] {
                let error = validate_response(&task("lanzou", name), &response(200, Some(mime)))
                    .unwrap_err();
                assert!(error.starts_with("MEDIA_PROBE_ERROR:"));
                assert!(error.contains("浏览器") && error.contains("分片已保留"));
            }
        }
    }

    #[test]
    fn intentional_html_and_undeclared_file_types_are_not_globally_blocked() {
        for name in [
            "page.html",
            "page.HTM",
            "source.xhtml",
            "notes.txt",
            "data.json",
            "download",
            "unknown.custom",
        ] {
            assert!(
                validate_response(&task("lanzou", name), &response(200, Some("text/html"))).is_ok()
            );
        }
        for source in ["desktop", "extension", "quark", "not-lanzou"] {
            assert!(validate_response(
                &task(source, "saved.exe"),
                &response(200, Some("text/html"))
            )
            .is_ok());
        }
    }

    #[test]
    fn unknown_or_non_html_mime_and_failed_http_status_keep_existing_handling() {
        for mime in [
            None,
            Some("application/octet-stream"),
            Some("video/mp4"),
            Some("text/plain"),
            Some("application/json"),
            Some("text/html-not-a-mime"),
        ] {
            assert!(
                validate_response(&task("lanzou", "archive.exe"), &response(200, mime)).is_ok()
            );
        }
        for status in [302, 403, 416, 503] {
            assert!(validate_response(
                &task("lanzou", "archive.exe"),
                &response(status, Some("text/html"))
            )
            .is_ok());
        }
    }

    #[test]
    fn range_responses_use_the_same_guard_without_carrying_secrets() {
        assert!(
            validate_binary_response(true, &response(206, Some("application/xhtml+xml"))).is_err()
        );
        assert!(validate_binary_response(false, &response(206, Some("text/html"))).is_ok());
        let mut task = task("lanzou", "archive.exe");
        task.url = "https://private.invalid/?token=synthetic-private".into();
        task.headers
            .insert("Cookie".into(), "synthetic-cookie".into());
        let error = validate_response(&task, &response(200, Some("text/html"))).unwrap_err();
        assert!(!error.contains("synthetic") && !error.contains("private.invalid"));
    }

    #[test]
    fn baidu_browser_tasks_reject_interstitial_responses_before_writing() {
        let mut task = task("browser", "sample.txt");
        task.url = "https://d.pcs.baidu.com/file?token=synthetic-private".into();
        for status in [200, 206] {
            for mime in [None, Some("Text/HTML; charset=UTF-8"), Some("application/problem+json")] {
                let error = validate_response(&task, &response(status, mime)).unwrap_err();
                assert!(error.contains("百度网盘") && !error.contains("synthetic-private"));
            }
            assert!(validate_response(&task, &response(status, Some("text/plain"))).is_ok());
        }
        assert!(validate_response(&task, &response(403, Some("text/html"))).is_ok());
        task.url = "https://example.invalid/?next=pan.baidu.com".into();
        assert!(validate_response(&task, &response(200, Some("text/html"))).is_ok());
    }
}
