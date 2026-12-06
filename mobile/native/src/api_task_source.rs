use crate::{manager::SharedManager, models::TaskKind};
use url::Url;

pub(super) async fn resolve(manager: &SharedManager, id: &str) -> Result<Url, String> {
    let task = manager
        .store
        .get_task(id)
        .await?
        .ok_or("任务已不存在，请返回任务列表")?;
    if task.task_kind != TaskKind::Http || task.source == "telegram-authorized" {
        return Err("此任务没有可以打开的原链接".into());
    }
    if let Some(share) = task
        .cloud_refresh
        .as_ref()
        .filter(|share| share.platform == "quark" || share.platform == "pikpak")
    {
        let share_id = &share.share_id;
        if share_id.is_empty()
            || share_id.len() > 256
            || !share_id
                .bytes()
                .all(|value| value.is_ascii_alphanumeric() || matches!(value, b'-' | b'_'))
        {
            return Err("无法识别网盘分享链接，请重新复制分享地址".into());
        }
        let base = if share.platform == "pikpak" {
            "https://mypikpak.com/s/"
        } else {
            "https://pan.quark.cn/s/"
        };
        return Url::parse(&format!("{base}{share_id}"))
            .map_err(|_| "无法识别网盘分享链接".to_owned());
    }

    if task.url.chars().any(char::is_control) {
        return Err("原链接格式无效，无法打开".into());
    }
    let url = Url::parse(&task.url).map_err(|_| "原链接格式无效，无法打开")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("原链接须为不带用户名或密码的 HTTP(S) 地址".into());
    }
    Ok(url)
}
