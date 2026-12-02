use super::*;

impl Store {
    /// 调度器每次只取空闲槽位所需的 ID，任务在获得操作锁后读取一次。
    pub(crate) async fn dispatch_candidates(
        &self,
        now: u64,
        slots: usize,
    ) -> Result<Vec<String>, String> {
        let connection = self.connection.lock().await;
        let mut statement = connection.prepare_cached(
            "SELECT id FROM tasks WHERE status='queued' OR (status='scheduled' AND scheduled_at<=?1)
             ORDER BY priority ASC, queue_position ASC, created_at DESC, rowid ASC LIMIT ?2",
        ).map_err(|e| format!("读取下载队列失败：{e}"))?;
        let rows = statement
            .query_map(params![now, slots], |row| row.get(0))
            .map_err(|e| format!("读取下载队列失败：{e}"))?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| format!("读取下载队列失败：{e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dispatch_only_reads_due_ids_in_queue_order_after_reopen() {
        let root = tempfile::tempdir().unwrap();
        let open = || {
            let path = root.path().to_owned();
            tokio::task::spawn_blocking(move || Store::open(path).unwrap())
        };
        let store = open().await.unwrap();
        let mut task = crate::bt::tests::bt_task_for_test();
        for (id, status, priority, position, created, when) in [
            ("history", TaskStatus::Completed, -100, 0, 0, None),
            ("future", TaskStatus::Scheduled, -100, 0, 0, Some(101)),
            ("no-date", TaskStatus::Scheduled, -100, 0, 0, None),
            ("due", TaskStatus::Scheduled, -1, 7, 0, Some(100)),
            ("old", TaskStatus::Queued, 0, 2, 8, None),
            ("new", TaskStatus::Queued, 0, 2, 9, None),
            ("first", TaskStatus::Queued, 0, 1, 0, None),
        ] {
            task.id = id.into();
            task.status = status;
            task.priority = priority;
            task.queue_position = position;
            task.created_at = created;
            task.scheduled_at = when;
            store.upsert_task(&task).await.unwrap();
        }
        drop(store);
        let reopened = open().await.unwrap();
        assert_eq!(
            reopened.dispatch_candidates(100, 3).await.unwrap(),
            ["due", "first", "new"]
        );
        assert_eq!(
            reopened.dispatch_candidates(101, 6).await.unwrap(),
            ["future", "due", "first", "new", "old"]
        );
    }
}
