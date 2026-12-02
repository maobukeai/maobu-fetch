use super::*;
use crate::media::guest;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum MediaAccess {
    Standard,
    Guest,
    Account,
}

impl DownloadManager {
    // Keep the large transfer state machine on the heap in each access phase. The worker
    // also supports BT, native HTTP, live manifests and external media on the same stack.
    fn transfer_with_access(
        self: SharedManager,
        task: DownloadTask,
        token: CancellationToken,
        access: MediaAccess,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<DownloadTask, String>> + Send>>
    {
        Box::pin(self.download_attempt(task, token, access))
    }
    pub(super) async fn media_access_settings(&self, access: MediaAccess) -> AppSettings {
        let mut settings = self.settings().await;
        if access == MediaAccess::Guest {
            settings.youtube_po_token.clear();
        }
        settings
    }
    pub(super) async fn download_once(
        self: SharedManager,
        task: DownloadTask,
        token: CancellationToken,
    ) -> Result<DownloadTask, String> {
        if !guest::applies(&task.url) {
            return self
                .transfer_with_access(task, token, MediaAccess::Standard)
                .await;
        }
        let mut public = task.clone();
        public
            .headers
            .retain(|name, _| !is_temporary_request_header(name));
        let result = self
            .clone()
            .transfer_with_access(public, token.clone(), MediaAccess::Guest)
            .await;
        if token.is_cancelled() || !result.as_ref().is_err_and(|err| guest::permission(err)) {
            return result;
        }

        let settings = self.settings().await;
        let header = |name: &str| {
            task.headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.clone())
        };
        let (cookie, referer, ua) = guest::credentials(
            &task.url,
            (header("cookie"), header("referer"), header("user-agent")),
            &self.store,
        )
        .await;
        let extra = task
            .headers
            .keys()
            .any(|k| request_headers::sensitive_name(k) && !k.eq_ignore_ascii_case("cookie"));
        if cookie.is_none() && !extra && !guest::youtube_token(&settings, &task.url) {
            return result;
        }
        if token.is_cancelled() {
            return Err("任务已暂停".into());
        }
        let Some(mut retry) = self.store.get_task(&task.id).await? else {
            return Err("任务已删除".into());
        };
        // A CDN denial cannot authorize applying the original site's login to a new origin.
        if retry.url != task.url || retry.status != TaskStatus::Downloading {
            return result;
        }
        retry.headers = task.headers;
        retry
            .headers
            .retain(|k, _| !k.eq_ignore_ascii_case("cookie"));
        for (name, value) in [("Cookie", cookie), ("Referer", referer), ("User-Agent", ua)] {
            if let Some(value) = value {
                retry.headers.insert(name.to_string(), value);
            }
        }
        self.transfer_with_access(retry, token, MediaAccess::Account)
            .await
    }
}
