use super::*;
use crate::models::{CloudRefreshMeta, QuarkRefreshMeta};

pub(super) fn quark_details(task: &DownloadTask) -> Option<&QuarkRefreshMeta> {
    let meta = task.cloud_refresh.as_ref()?;
    if task.source != "quark"
        || meta.platform != "quark"
        || task.body.is_some()
        || task
            .method
            .as_deref()
            .is_some_and(|method| !method.eq_ignore_ascii_case("GET"))
    {
        return None;
    }
    meta.quark.as_ref()
}

pub(super) fn quark_total(task: &DownloadTask, probe_total: u64) -> Result<u64, String> {
    let Some(details) = quark_details(task) else {
        return Ok(probe_total);
    };
    let Some(size) = details.expected_size.or_else(|| {
        (task.total_bytes > 0 && (task.downloaded_bytes > 0 || !task.segments.is_empty()))
            .then_some(task.total_bytes)
    }) else {
        return Ok(probe_total);
    };
    if probe_total != 0 && probe_total != size {
        return Err(format!("{REMOTE_CHANGED_PREFIX}夸克返回的文件大小与分享中的原文件不符，已保留旧分片，请重新解析原分享"));
    }
    Ok(size)
}

pub(super) fn validate_quark_file_size(task: &DownloadTask) -> Result<(), String> {
    if quark_details(task)
        .and_then(|details| details.expected_size)
        .is_some_and(|size| size != task.downloaded_bytes)
    {
        return Err(format!(
            "{REMOTE_CHANGED_PREFIX}夸克下载数据的大小与原文件不符，已保留临时文件"
        ));
    }
    Ok(())
}

impl DownloadManager {
    pub(super) async fn refresh_quark_link(
        &self,
        task: &mut DownloadTask,
        meta: &CloudRefreshMeta,
        cancel: &CancellationToken,
    ) -> Result<bool, String> {
        let Some(details) = quark_details(task) else {
            return Err("缺少可核对的夸克原文件，请重新解析原分享后手动换链".into());
        };
        let cookie = if details.used_account {
            self.quark_refresh_credential(meta).await?
        } else {
            None
        };
        let network = cloud_request_context(&self.settings().await, Some(task), cancel.clone())?;
        #[cfg(test)]
        let fixture = self.quark_refresh_fixture.read().await.clone();
        #[cfg(test)]
        let network = match &fixture {
            Some(endpoint) => network.with_test_endpoint(endpoint),
            None => network,
        };
        let direct = crate::quark::refresh_selected_file(meta, cookie.as_deref(), &network).await?;
        // Fixture remapping only happens after Quark returned a validated HTTPS link.
        #[cfg(test)]
        let direct = if fixture.is_some() {
            crate::quark::QuarkDirectUrlResult {
                url: network.endpoint(&direct.url),
                ..direct
            }
        } else {
            direct
        };
        apply_quark_link(task, direct)?;
        Ok(true)
    }

    async fn quark_refresh_credential(
        &self,
        _meta: &CloudRefreshMeta,
    ) -> Result<Option<String>, String> {
        #[cfg(target_os = "android")]
        {
            let cookie = crate::mobile_bridge::android_string("quarkShareCookie", &_meta.share_id)
                .map_err(|_| "无法读取夸克登录会话，请在官方分享页重新登录后重试")?;
            if !cookie.trim().is_empty() {
                return Ok(Some(cookie));
            }
        }
        self.store
            .media_credential_get_matching("pan.quark.cn")
            .await
            .map(|value| {
                value
                    .map(|credential| credential.cookie)
                    .filter(|cookie| !cookie.trim().is_empty())
            })
            .map_err(|_| "无法读取夸克本机凭证，请在凭证管理中重新录入".into())
    }
}

fn apply_quark_link(
    task: &mut DownloadTask,
    direct: crate::quark::QuarkDirectUrlResult,
) -> Result<(), String> {
    let mut headers = request_headers::retarget(&task.headers, &task.url, &direct.url);
    // Only the refreshed direct link may reattach credentials. Previous temporary credentials
    // must not be reused even if the CDN origin stayed the same.
    headers.retain(|key, _| !request_headers::sensitive_name(key));
    headers.extend(direct.headers);
    if task.url == direct.url && task.headers == headers {
        return Err("夸克返回的直链和请求头未变化，请在官方分享页检查访问权限并手动换链".into());
    }
    task.url = direct.url;
    task.headers = headers;
    task.final_url = None;
    task.response_status = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task() -> DownloadTask {
        let mut task = super::super::tests::test_task(
            Path::new("unused"),
            "task.zip",
            CollisionPolicy::Rename,
        );
        task.url = "https://files.example/old".into();
        task.source = "quark".into();
        task.cloud_refresh = Some(CloudRefreshMeta {
            platform: "quark".into(),
            share_id: "share".into(),
            file_id: "file".into(),
            quark: Some(QuarkRefreshMeta {
                expected_size: Some(15),
                ..Default::default()
            }),
            ..Default::default()
        });
        task
    }

    #[test]
    fn quark_refresh_excludes_other_tasks_and_retains_progress() {
        let mut task = task();
        task.downloaded_bytes = 2;
        task.etag = Some("\"original\"".into());
        task.headers.insert("Cookie".into(), "stale=value".into());
        task.headers.insert("Accept".into(), "*/*".into());
        assert_eq!(quark_total(&task, 15).unwrap(), 15);
        assert_eq!(quark_total(&task, 0).unwrap(), 15);
        assert!(quark_total(&task, 16)
            .unwrap_err()
            .starts_with(REMOTE_CHANGED_PREFIX));
        assert!(validate_quark_file_size(&task).is_err());

        apply_quark_link(
            &mut task,
            crate::quark::QuarkDirectUrlResult {
                url: "https://files.example/new".into(),
                headers: HashMap::from([("Referer".into(), "https://pan.quark.cn/".into())]),
                cloud_refresh: None,
            },
        )
        .unwrap();
        assert_eq!(task.downloaded_bytes, 2);
        assert_eq!(task.etag.as_deref(), Some("\"original\""));
        assert!(!task.headers.contains_key("Cookie"));
        assert_eq!(task.headers.get("Accept").unwrap(), "*/*");
        assert!(quark_details(&task).is_some());

        task.source = "extension".into();
        assert!(quark_details(&task).is_none());
        assert_eq!(quark_total(&task, 16).unwrap(), 16);
    }
}
