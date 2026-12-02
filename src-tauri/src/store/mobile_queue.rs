use super::*;
use crate::models::{MAX_PRIORITY, MIN_PRIORITY, PRIORITY_STEP};
use serde::Serialize;

#[derive(Clone, Copy)]
pub(crate) enum QueuePriorityChange {
    Set(i32),
    Raise,
    Lower,
    Tail,
}

#[derive(Serialize)]
pub(crate) struct QueuePriorityUpdate {
    pub id: String,
    pub priority: i32,
    pub queue_position: i64,
}

#[derive(Clone, Copy)]
pub(crate) enum QueuePlacement {
    Before,
    After,
}

#[derive(Serialize)]
pub(crate) struct QueuePositionUpdate {
    pub id: String,
    pub queue_position: i64,
}

pub(crate) enum QueueMoveOutcome {
    Stale,
    Unchanged,
    Moved(Vec<QueuePositionUpdate>),
}

impl Store {
    pub(crate) async fn place_waiting_task(
        &self,
        id: &str,
        anchor: &str,
        placement: QueuePlacement,
        expected_priority: i32,
    ) -> Result<QueueMoveOutcome, String> {
        if id == anchor {
            return Ok(QueueMoveOutcome::Stale);
        }
        let mut connection = self.connection.lock().await;
        let transaction = connection.transaction().map_err(position_error)?;
        let mut bucket: Vec<(String, i64)> = {
            let mut statement = transaction
                .prepare_cached(
                    "SELECT id, queue_position FROM tasks
                     WHERE priority=?1 AND status IN ('queued', 'scheduled')
                     ORDER BY queue_position ASC, created_at DESC, rowid ASC",
                )
                .map_err(position_error)?;
            let rows = statement
                .query_map([expected_priority], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(position_error)?;
            rows.collect::<rusqlite::Result<_>>()
                .map_err(position_error)?
        };
        let (Some(from), Some(anchor_index)) = (
            bucket.iter().position(|(key, _)| key == id),
            bucket.iter().position(|(key, _)| key == anchor),
        ) else {
            return Ok(QueueMoveOutcome::Stale);
        };
        let target = anchor_index - usize::from(from < anchor_index)
            + usize::from(matches!(placement, QueuePlacement::After));
        if from == target {
            return Ok(QueueMoveOutcome::Unchanged);
        }

        let slots = distinct_position_slots(bucket.iter().map(|(_, position)| *position))?;
        if from < target {
            bucket[from..=target].rotate_left(1);
        } else {
            bucket[target..=from].rotate_right(1);
        }
        let mut updates = Vec::new();
        {
            let mut writer = transaction
                .prepare_cached("UPDATE tasks SET queue_position=?1 WHERE id=?2")
                .map_err(position_error)?;
            for ((id, original), queue_position) in bucket.into_iter().zip(slots) {
                if original != queue_position {
                    writer
                        .execute(params![queue_position, id])
                        .map_err(position_error)?;
                    updates.push(QueuePositionUpdate { id, queue_position });
                }
            }
        }
        transaction.commit().map_err(position_error)?;
        Ok(QueueMoveOutcome::Moved(updates))
    }

    pub(crate) async fn set_selected_queue_priority(
        &self,
        ids: &[String],
        change: QueuePriorityChange,
    ) -> Result<Vec<QueuePriorityUpdate>, String> {
        // Read and edit only the two order fields, in the same transaction as the eligibility check.
        let mut connection = self.connection.lock().await;
        let transaction = connection.transaction().map_err(queue_error)?;
        let mut selected = Vec::with_capacity(ids.len());
        {
            let mut statement = transaction
                .prepare_cached(
                    "SELECT priority, queue_position, created_at, rowid FROM tasks
                 WHERE id=?1 AND status NOT IN ('completed', 'cancelled')",
                )
                .map_err(queue_error)?;
            for id in ids {
                if let Some((priority, position, created, rowid)) = statement
                    .query_row([id], |row| {
                        Ok((
                            row.get::<_, i32>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, u64>(2)?,
                            row.get::<_, i64>(3)?,
                        ))
                    })
                    .optional()
                    .map_err(queue_error)?
                {
                    selected.push((id, priority, position, created, rowid));
                }
            }
        }

        let mut tail = 0;
        if matches!(change, QueuePriorityChange::Tail) && !selected.is_empty() {
            // Preserve the current dispatch order among the selected tasks at the new tail.
            selected.sort_by_key(|(_, priority, position, created, rowid)| {
                (*priority, *position, std::cmp::Reverse(*created), *rowid)
            });
            tail = transaction
                .query_row(
                    "SELECT COALESCE(MAX(queue_position), 0) FROM tasks",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(queue_error)?;
        }
        let mut updated = Vec::with_capacity(selected.len());
        {
            let mut write = transaction
                .prepare_cached("UPDATE tasks SET priority=?1, queue_position=?2 WHERE id=?3")
                .map_err(queue_error)?;
            for (id, old_priority, old_position, _, _) in selected {
                let (mut priority, mut position) = (old_priority, old_position);
                match change {
                    QueuePriorityChange::Set(value) => priority = value,
                    QueuePriorityChange::Raise => priority = priority.saturating_sub(PRIORITY_STEP),
                    QueuePriorityChange::Lower => priority = priority.saturating_add(PRIORITY_STEP),
                    QueuePriorityChange::Tail => {
                        priority = MAX_PRIORITY;
                        tail = tail
                            .checked_add(1)
                            .ok_or("队列位置已达上限，请调整队列顺序后重试")?;
                        position = tail;
                    }
                }
                priority = priority.clamp(MIN_PRIORITY, MAX_PRIORITY);
                if (priority, position) != (old_priority, old_position) {
                    write
                        .execute(params![priority, position, id])
                        .map_err(queue_error)?;
                    updated.push(QueuePriorityUpdate {
                        id: id.clone(),
                        priority,
                        queue_position: position,
                    });
                }
            }
        }
        transaction.commit().map_err(queue_error)?;
        Ok(updated)
    }
}

fn queue_error(_: rusqlite::Error) -> String {
    "更新队列优先级失败，请检查任务数据库后重试".into()
}

fn position_error(_: rusqlite::Error) -> String {
    "更新队列位置失败，请检查任务数据库后重试".into()
}

fn distinct_position_slots(positions: impl Iterator<Item = i64>) -> Result<Vec<i64>, String> {
    let mut slots = Vec::<i64>::new();
    for position in positions {
        // Preserve sparse positions. Legacy ties need distinct slots to keep the new order
        // independent of the creation-time and rowid tiebreakers.
        let slot = match slots.last().copied() {
            Some(previous) if previous >= position => previous
                .checked_add(1)
                .ok_or("队列位置已达上限，请先调整队列顺序后重试")?,
            _ => position,
        };
        slots.push(slot);
    }
    Ok(slots)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn anchor_move_checks_fresh_queue_and_only_changes_waiting_slots() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().to_owned();
        let store = tokio::task::spawn_blocking(move || Store::open(path).unwrap())
            .await
            .unwrap();
        let mut task = crate::bt::tests::bt_task_for_test();
        task.downloaded_bytes = 11;
        task.per_task_speed_limit = 12;
        for (id, status, priority, position) in [
            ("first", TaskStatus::Queued, 0, 10),
            ("paused", TaskStatus::Paused, 0, 14),
            ("scheduled", TaskStatus::Scheduled, 0, 30),
            ("elsewhere", TaskStatus::Queued, 1, 35),
            ("last", TaskStatus::Queued, 0, 50),
        ] {
            task.id = id.into();
            task.status = status;
            task.priority = priority;
            task.queue_position = position;
            task.scheduled_at = (task.status == TaskStatus::Scheduled).then_some(100);
            store.upsert_task(&task).await.unwrap();
        }
        let ahead = store
            .place_waiting_task("last", "first", QueuePlacement::Before, 0)
            .await
            .unwrap();
        assert!(matches!(
            ahead,
            QueueMoveOutcome::Moved(ref changes)
                if changes.iter().map(|row| (row.id.as_str(), row.queue_position)).collect::<Vec<_>>()
                    == [("last", 10), ("first", 30), ("scheduled", 50)]
        ));
        assert!(matches!(
            store
                .place_waiting_task("last", "first", QueuePlacement::Before, 0)
                .await
                .unwrap(),
            QueueMoveOutcome::Unchanged
        ));
        assert!(matches!(
            store
                .place_waiting_task("last", "scheduled", QueuePlacement::After, 0)
                .await
                .unwrap(),
            QueueMoveOutcome::Moved(_)
        ));
        assert_eq!(
            store.dispatch_candidates(99, 8).await.unwrap(),
            ["first", "last", "elsewhere"]
        );
        assert_eq!(
            store.dispatch_candidates(100, 8).await.unwrap(),
            ["first", "scheduled", "last", "elsewhere"]
        );
        for (id, anchor, expected) in [
            ("last", "paused", 0),
            ("last", "elsewhere", 0),
            ("last", "first", 1),
            ("last", "last", 0),
            ("missing", "first", 0),
        ] {
            assert!(matches!(
                store
                    .place_waiting_task(id, anchor, QueuePlacement::Before, expected)
                    .await
                    .unwrap(),
                QueueMoveOutcome::Stale
            ));
        }
        let scheduled = store.get_task("scheduled").await.unwrap().unwrap();
        assert_eq!(scheduled.queue_position, 30);
        assert_eq!(scheduled.status, TaskStatus::Scheduled);
        assert_eq!(scheduled.scheduled_at, Some(100));
        assert_eq!(scheduled.priority, 0);
        assert_eq!(scheduled.downloaded_bytes, 11);
        assert_eq!(scheduled.per_task_speed_limit, 12);
        assert_eq!(
            store
                .get_task("paused")
                .await
                .unwrap()
                .unwrap()
                .queue_position,
            14
        );
        assert_eq!(
            store
                .get_task("elsewhere")
                .await
                .unwrap()
                .unwrap()
                .queue_position,
            35
        );

        let mut first = store.get_task("first").await.unwrap().unwrap();
        first.status = TaskStatus::Downloading;
        store.upsert_task(&first).await.unwrap();
        assert!(matches!(
            store
                .place_waiting_task("first", "last", QueuePlacement::After, 0)
                .await
                .unwrap(),
            QueueMoveOutcome::Stale
        ));
    }

    #[tokio::test]
    async fn anchor_move_resolves_legacy_ties_in_dispatch_order() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().to_owned();
        let store = tokio::task::spawn_blocking(move || Store::open(path).unwrap())
            .await
            .unwrap();
        let mut task = crate::bt::tests::bt_task_for_test();
        task.status = TaskStatus::Queued;
        task.priority = 0;
        task.created_at = 50;
        for (id, position) in [("z-first", 5), ("a-second", 5), ("gap", 12)] {
            task.id = id.into();
            task.queue_position = position;
            store.upsert_task(&task).await.unwrap();
        }
        assert_eq!(
            store.dispatch_candidates(99, 5).await.unwrap(),
            ["z-first", "a-second", "gap"]
        );
        let result = store
            .place_waiting_task("z-first", "a-second", QueuePlacement::After, 0)
            .await
            .unwrap();
        assert!(matches!(result, QueueMoveOutcome::Moved(_)));
        assert_eq!(
            store.dispatch_candidates(99, 5).await.unwrap(),
            ["a-second", "z-first", "gap"]
        );
        assert_eq!(
            store.get_task("gap").await.unwrap().unwrap().queue_position,
            12
        );
    }

    #[tokio::test]
    async fn bulk_priority_updates_only_selected_order_and_persists_dispatch_tail() {
        let directory = tempfile::tempdir().unwrap();
        let open = || {
            let path = directory.path().to_owned();
            tokio::task::spawn_blocking(move || Store::open(path).unwrap())
        };
        let store = open().await.unwrap();
        let mut task = crate::bt::tests::bt_task_for_test();
        task.downloaded_bytes = 123;
        task.per_task_speed_limit = 456;
        for (id, status, priority, position) in [
            ("selected-queued", TaskStatus::Queued, -7, 5),
            ("selected-scheduled", TaskStatus::Scheduled, 4, 2),
            ("selected-history", TaskStatus::Completed, -20, 3),
            ("selected-archived", TaskStatus::Cancelled, 30, 4),
            ("other-at-tail", TaskStatus::Queued, MAX_PRIORITY, 20),
        ] {
            task.id = id.into();
            task.status = status;
            task.priority = priority;
            task.queue_position = position;
            task.scheduled_at = (task.status == TaskStatus::Scheduled).then_some(100);
            store.upsert_task(&task).await.unwrap();
        }
        let ids = [
            "selected-scheduled",
            "selected-history",
            "selected-queued",
            "selected-archived",
            "missing",
        ]
        .map(String::from);
        let priorities = |updates: Vec<QueuePriorityUpdate>| -> Vec<i32> {
            updates.into_iter().map(|update| update.priority).collect()
        };
        assert_eq!(
            priorities(
                store
                    .set_selected_queue_priority(&ids, QueuePriorityChange::Raise)
                    .await
                    .unwrap()
            ),
            [-6, -17]
        );
        assert_eq!(
            priorities(
                store
                    .set_selected_queue_priority(&ids, QueuePriorityChange::Lower)
                    .await
                    .unwrap()
            ),
            [4, -7]
        );
        assert_eq!(
            priorities(
                store
                    .set_selected_queue_priority(&ids, QueuePriorityChange::Set(-1))
                    .await
                    .unwrap()
            ),
            [-1, -1]
        );
        let tail = store
            .set_selected_queue_priority(&ids, QueuePriorityChange::Tail)
            .await
            .unwrap();
        assert_eq!(
            tail.iter()
                .map(|update| (update.id.as_str(), update.priority, update.queue_position))
                .collect::<Vec<_>>(),
            [
                ("selected-scheduled", MAX_PRIORITY, 21),
                ("selected-queued", MAX_PRIORITY, 22),
            ]
        );
        assert!(store
            .set_selected_queue_priority(&ids, QueuePriorityChange::Lower)
            .await
            .unwrap()
            .is_empty());
        drop(store);
        let reopened = open().await.unwrap();
        assert_eq!(
            reopened.dispatch_candidates(99, 10).await.unwrap(),
            ["other-at-tail", "selected-queued"]
        );
        assert_eq!(
            reopened.dispatch_candidates(100, 10).await.unwrap(),
            ["other-at-tail", "selected-scheduled", "selected-queued"]
        );
        let scheduled = reopened
            .get_task("selected-scheduled")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(scheduled.status, TaskStatus::Scheduled);
        assert_eq!(scheduled.downloaded_bytes, 123);
        assert_eq!(scheduled.per_task_speed_limit, 456);
        assert_eq!(
            reopened
                .get_task("selected-history")
                .await
                .unwrap()
                .unwrap()
                .priority,
            -20
        );
        assert_eq!(
            reopened
                .get_task("selected-archived")
                .await
                .unwrap()
                .unwrap()
                .priority,
            30
        );
    }
}
