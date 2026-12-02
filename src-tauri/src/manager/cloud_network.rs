use super::*;

pub(crate) fn cloud_request_context(settings: &AppSettings, task: Option<&DownloadTask>,
    cancel: CancellationToken) -> Result<crate::cloud_request::CloudRequestContext, String> {
    // 私网CDN的自动直连不能扩散到公网网盘API；只有显式任务覆盖继承到这里。
    let build = |redirect| {
        let builder = match task.filter(|task| task.proxy_override.is_some()) {
            Some(task) => task_client_builder(settings, task, redirect)?,
            None => client_builder(settings, redirect)?,
        };
        // Metadata endpoints may serve gzip even when the client requested identity.
        // The regular Range transport retains exact wire bytes for its offset checks.
        builder.gzip(true).brotli(true).deflate(true).build().map_err(|error| error.to_string())
    };
    Ok(crate::cloud_request::CloudRequestContext::new(
        build(reqwest::redirect::Policy::limited(10))?,
        build(reqwest::redirect::Policy::none())?,
        cancel,
    ))
}
