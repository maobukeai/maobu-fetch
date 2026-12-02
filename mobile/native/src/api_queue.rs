use crate::{
    api::required,
    manager::SharedManager,
    models::{DownloadTask, TaskStatus, MAX_PRIORITY, MIN_PRIORITY},
    store::mobile_queue::{QueueMoveOutcome, QueuePlacement, QueuePriorityChange},
};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone, Copy)]
enum Direction {
    Up,
    Down,
}

pub(super) async fn reorder(m: &SharedManager, params: &Value) -> Result<Value, String> {
    let id = required(params, "id")?;
    if params.get("placement").is_some()
        || params.get("anchor_id").is_some()
        || params.get("expected_priority").is_some()
    {
        return place_task(m, params, id).await;
    }
    let direction = match required(params, "direction")? {
        "up" => Direction::Up,
        "down" => Direction::Down,
        _ => return Err("请选择上移或下移队列".into()),
    };
    let tasks = m.list().await?;
    let ids = moved_ids(&tasks, id, direction)?;
    m.reorder(&ids).await?;
    Ok(json!(ids))
}

async fn place_task(m: &SharedManager, params: &Value, id: &str) -> Result<Value, String> {
    let anchor = required(params, "anchor_id")?;
    let placement = match required(params, "placement")? {
        "before" => QueuePlacement::Before,
        "after" => QueuePlacement::After,
        _ => return Err("请选择放在目标任务之前或之后".into()),
    };
    let priority = params["expected_priority"]
        .as_i64()
        .and_then(|value| i32::try_from(value).ok())
        .filter(|value| (MIN_PRIORITY..=MAX_PRIORITY).contains(value))
        .ok_or("队列优先级无效，请重新选择目标任务")?;
    if params.get("direction").is_some() {
        return Err("请使用一种队列移动方式".into());
    }
    let status = match m
        .place_waiting_task(id, anchor, placement, priority)
        .await?
    {
        QueueMoveOutcome::Stale => "stale",
        QueueMoveOutcome::Unchanged => "unchanged",
        QueueMoveOutcome::Moved(_) => "moved",
    };
    Ok(json!({ "status": status }))
}

pub(super) async fn change_priority(m: &SharedManager, params: &Value) -> Result<Value, String> {
    let ids: Vec<String> = serde_json::from_value(params["ids"].clone())
        .map_err(|_| "请选择要调整队列优先级的任务")?;
    let mut seen = HashSet::new();
    if ids.is_empty()
        || ids
            .iter()
            .any(|id| id.trim().is_empty() || !seen.insert(id))
    {
        return Err("所选任务为空或重复，请重新选择".into());
    }
    let change = match required(params, "action")? {
        "raise" => QueuePriorityChange::Raise,
        "lower" => QueuePriorityChange::Lower,
        "tail" => QueuePriorityChange::Tail,
        "set" => QueuePriorityChange::Set(
            params["priority"]
                .as_i64()
                .and_then(|value| i32::try_from(value).ok())
                .filter(|value| (MIN_PRIORITY..=MAX_PRIORITY).contains(value))
                .ok_or("优先级必须在 -1000 到 1000 之间")?,
        ),
        _ => return Err("不支持该批量队列操作".into()),
    };
    let count = ids.len();
    let updates = m.update_selected_queue_priority(ids, change).await?;
    Ok(json!({
        "affected": updates.len(),
        "affected_ids": updates.iter().map(|update| &update.id).collect::<Vec<_>>(),
        "skipped": count - updates.len(),
    }))
}

fn queued(task: &DownloadTask) -> bool {
    matches!(task.status, TaskStatus::Queued | TaskStatus::Scheduled)
}

fn moved_ids(
    tasks: &[DownloadTask],
    id: &str,
    direction: Direction,
) -> Result<Vec<String>, String> {
    let mut ordered: Vec<_> = tasks.iter().collect();
    ordered.sort_by(|a, b| {
        a.queue_position
            .cmp(&b.queue_position)
            .then(b.created_at.cmp(&a.created_at))
            .then(a.id.cmp(&b.id))
    });
    let current = ordered
        .iter()
        .position(|t| t.id == id && queued(t))
        .ok_or("任务已离开等待队列，请刷新后重试")?;
    let same_group =
        |task: &&DownloadTask| queued(task) && task.priority == ordered[current].priority;
    let neighbor = match direction {
        Direction::Up => ordered[..current].iter().rposition(same_group),
        Direction::Down => ordered[current + 1..]
            .iter()
            .position(same_group)
            .map(|offset| current + 1 + offset),
    }
    .ok_or("任务已在同优先级队列边缘")?;
    ordered.swap(current, neighbor);
    Ok(ordered.into_iter().map(|task| task.id.clone()).collect())
}
