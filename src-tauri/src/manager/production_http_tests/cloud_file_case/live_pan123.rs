use super::{cloud_request_context, AppSettings, CancellationToken, Input};
use crate::pan123;

// The project maintainer offers this guest link at https://www.v2ex.com/t/1249785.
// The pinned hash is the GitHub release asset digest for v0.3.1.
const SHARE: &str = "https://1813680010.share.123pan.cn/123pan/gvvlVv-EkKS3";
const APK_NAME: &str = "app-full-withAccessibility-armeabi-v7a-release.apk";
const APK_SIZE: u64 = 7_343_375;
const APK_SHA256: &str = "d1f65f5db26515d444b21c38862b3659e610dda52075c328bbfacc2dd13cc79a";

pub(super) async fn resolve(settings: &AppSettings) -> Input {
    let network = cloud_request_context(settings, None, CancellationToken::new())
        .expect("build an isolated cloud client");
    let share = pan123::inspect_pan123_share_with_context(SHARE, None, &network)
        .await
        .expect("guest file listing must return the author's public folder");
    assert!(share.is_folder && !share.requires_password);
    let file = share
        .files
        .iter()
        .find(|file| file.name == APK_NAME)
        .expect("the author’s public share must still contain the pinned file");
    assert_eq!(file.size, APK_SIZE);
    let direct = pan123::resolve_pan123_file_with_context(
        &share.share_key,
        file.id,
        &file.s3_key_flag,
        file.size,
        &file.etag,
        None,
        None,
        &network,
    )
    .await
    .expect("guest direct resolution must succeed without credentials");
    assert!(direct.headers.keys().all(|name| !matches!(
        name.to_ascii_lowercase().as_str(),
        "cookie" | "authorization"
    )));
    eprintln!("PUBLIC_123_GUEST listing=true resolved=true bytes={APK_SIZE}");
    Input {
        url: direct.url,
        headers: direct.headers,
        public_share_url: SHARE.into(),
        expected_sha256: APK_SHA256.into(),
    }
}
