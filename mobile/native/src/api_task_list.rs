use crate::{
    api::{encoded, required},
    manager::SharedManager,
    task_transfer::portable_tasks,
};
use serde_json::{json, Value};
use std::collections::HashSet;

pub(in crate::api) async fn dispatch(
    m: &SharedManager,
    command: &str,
    p: &Value,
) -> Result<Value, String> {
    match command {
        "task_list_export" => {
            let ids = selected_ids(p)?;
            encoded(portable_tasks::export(&m.list().await?, ids.as_ref())?)
        }
        "task_list_import_preview" => {
            encoded(portable_tasks::preview(m, &read_task_file(p)?).await?)
        }
        "task_list_import" => {
            let report = portable_tasks::restore(m, &read_task_file(p)?, None).await?;
            Ok(
                json!({"tasks_imported": report.tasks.len(), "tasks_skipped": report.skipped_tasks,
                "tasks_failed": report.failed_tasks}),
            )
        }
        _ => Err("无法识别任务列表操作".into()),
    }
}

fn read_task_file(p: &Value) -> Result<Vec<Value>, String> {
    let raw = required(p, "json")?;
    if raw.len() > portable_tasks::MAX_JSON_BYTES {
        return Err("任务列表文件不能超过 5 MB".into());
    }
    let document = serde_json::from_str(raw).map_err(|_| "任务列表 JSON 格式无效")?;
    portable_tasks::read_items(document, true)
}

fn selected_ids(p: &Value) -> Result<Option<HashSet<String>>, String> {
    let Some(value) = p.get("task_ids") else {
        return Ok(None);
    };
    let ids = value.as_array().ok_or("所选任务格式无效")?;
    if ids.is_empty() || ids.len() > portable_tasks::MAX_ITEMS {
        return Err("请选择 1 至 5000 个任务后再导出".into());
    }
    ids.iter()
        .map(|id| {
            id.as_str()
                .and_then(super::client::safe_id)
                .ok_or_else(|| "所选任务编号无效".into())
        })
        .collect::<Result<HashSet<_>, _>>()
        .map(Some)
}
