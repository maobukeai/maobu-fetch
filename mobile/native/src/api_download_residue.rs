use crate::{
    api::encoded,
    manager::{
        orphan_cache::{self, Residue},
        SharedManager,
    },
    platform::DIRS,
};
use serde_json::{json, Value};
use std::sync::Mutex;
use uuid::Uuid;

struct Review {
    key: String,
    candidates: Vec<Residue>,
}

static REVIEW: Mutex<Option<Review>> = Mutex::new(None);

pub(super) async fn inspect(manager: &SharedManager) -> Result<Value, String> {
    let destination = DIRS.get().ok_or("应用存储尚未初始化")?.1.clone();
    let registered = manager
        .store
        .list_tasks()
        .await?
        .into_iter()
        .map(|task| task.id)
        .collect();
    let candidates =
        tokio::task::spawn_blocking(move || orphan_cache::inspect(&destination, &registered))
            .await
            .map_err(|_| "检查下载缓存时中断，请重试")??;
    let bytes = candidates
        .iter()
        .map(Residue::total_bytes)
        .fold(0, u64::saturating_add);
    let count = candidates.iter().map(Residue::file_count).sum::<usize>();
    let mut pending = REVIEW
        .lock()
        .map_err(|_| "无法保留清理清单，请重启应用后重试")?;
    if count == 0 {
        *pending = None;
        return Ok(json!({ "file_count": 0, "total_bytes": 0 }));
    }
    let key = Uuid::new_v4().to_string();
    *pending = Some(Review {
        key: key.clone(),
        candidates,
    });
    Ok(json!({ "review": key, "file_count": count, "total_bytes": bytes }))
}

pub(super) async fn clear(manager: &SharedManager, key: &str) -> Result<Value, String> {
    let reviewed = {
        let mut pending = REVIEW
            .lock()
            .map_err(|_| "无法读取清理清单，请重启应用后重试")?;
        if !pending.as_ref().is_some_and(|review| review.key == key) {
            return Err("清理清单已变化，请重新检查。".into());
        }
        pending.take().ok_or("请先检查下载残留。")?
    };
    encoded(orphan_cache::clear(&manager.store, reviewed.candidates).await?)
}
