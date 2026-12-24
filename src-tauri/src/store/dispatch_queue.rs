use super::*;

/// 托盘进度聚合专用轻量行，避免反序列化完整任务与海量 `segments_json`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TrayTaskRow {
    pub status: TaskStatus,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed: u64,
}

impl Store {
    /// 仅读取托盘聚合所需的活跃状态任务四字段，避免扫描已取消/已完成历史任务。
    pub(crate) async fn list_active_tray_rows(&self) -> Result<Vec<TrayTaskRow>, String> {
        let connection = self.connection.lock().await;
        let mut statement = connection
            .prepare_cached(
                "SELECT status, downloaded_bytes, total_bytes, speed FROM tasks
                 WHERE status IN ('queued','downloading','paused','scheduled','verifying','waiting_network')",
            )
            .map_err(|e| format!("读取托盘任务进度失败：{e}"))?;
        let rows = statement
            .query_map([], |row| {
                let status_str: String = row.get(0)?;
                Ok(TrayTaskRow {
                    status: TaskStatus::from_db(&status_str),
                    downloaded_bytes: row.get::<_, i64>(1)?.max(0) as u64,
                    total_bytes: row.get::<_, i64>(2)?.max(0) as u64,
                    speed: row.get::<_, i64>(3)?.max(0) as u64,
                })
            })
            .map_err(|e| format!("读取托盘任务进度失败：{e}"))?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| format!("读取托盘任务进度失败：{e}"))
    }

    /// 仅读取悬浮进度窗关心的进行中任务，避免启动时反序列化大量已终结历史任务。
    pub(crate) async fn list_active_progress_tasks(&self) -> Result<Vec<DownloadTask>, String> {
        let connection = self.connection.lock().await;
        let mut statement = connection
            .prepare_cached(
                "SELECT * FROM tasks
                 WHERE status IN ('queued','downloading','verifying','waiting_network')
                 ORDER BY queue_position ASC, created_at DESC",
            )
            .map_err(|e| format!("读取活动下载任务失败：{e}"))?;
        let rows = statement
            .query_map([], task_from_row)
            .map_err(|e| format!("读取活动下载任务失败：{e}"))?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|e| format!("读取活动下载任务失败：{e}"))
    }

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

    /// 返回最早待触发定时任务的时间戳（毫秒）；无定时任务时返回 `None`，
    /// 让调度器在空闲态彻底进入事件等待、避免 500ms 空转轮询。
    pub(crate) async fn next_scheduled_at(&self) -> Result<Option<u64>, String> {
        let connection = self.connection.lock().await;
        let mut statement = connection
            .prepare_cached(
                "SELECT MIN(scheduled_at) FROM tasks WHERE status='scheduled' AND scheduled_at IS NOT NULL",
            )
            .map_err(|e| format!("读取定时任务计划失败：{e}"))?;
        let next: Option<i64> = statement
            .query_row([], |row| row.get(0))
            .map_err(|e| format!("读取定时任务计划失败：{e}"))?;
        Ok(next.map(|value| value.max(0) as u64))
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
        assert_eq!(reopened.next_scheduled_at().await.unwrap(), Some(100));
    }

    #[tokio::test]
    async fn next_scheduled_at_is_none_when_idle() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().to_owned();
        let store = tokio::task::spawn_blocking(move || Store::open(path).unwrap())
            .await
            .unwrap();
        assert_eq!(store.next_scheduled_at().await.unwrap(), None);
        assert!(store.list_active_tray_rows().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn reopen_prunes_bloated_terminal_segments_but_preserves_resumable_and_normal() {
        let root = tempfile::tempdir().unwrap();
        let open = || {
            let path = root.path().to_owned();
            tokio::task::spawn_blocking(move || Store::open(path).unwrap())
        };
        let store = open().await.unwrap();
        let huge_segments: Vec<DownloadSegment> = (0..500)
            .map(|i| DownloadSegment {
                index: (i % 256) as u8,
                start_byte: 0,
                end_byte: 4096,
                downloaded_bytes: 2048,
                status: "cancelled".into(),
            })
            .collect();
        let small_segments: Vec<DownloadSegment> = (0..4)
            .map(|i| DownloadSegment {
                index: i as u8,
                start_byte: 0,
                end_byte: 1024,
                downloaded_bytes: 1024,
                status: "completed".into(),
            })
            .collect();

        let mut cancelled_huge = crate::bt::tests::bt_task_for_test();
        cancelled_huge.id = "cancelled-huge".into();
        cancelled_huge.status = TaskStatus::Cancelled;
        cancelled_huge.segments = huge_segments.clone();
        store.upsert_task(&cancelled_huge).await.unwrap();

        let mut paused_huge = crate::bt::tests::bt_task_for_test();
        paused_huge.id = "paused-huge".into();
        paused_huge.status = TaskStatus::Paused;
        paused_huge.segments = huge_segments;
        store.upsert_task(&paused_huge).await.unwrap();

        let mut completed_small = crate::bt::tests::bt_task_for_test();
        completed_small.id = "completed-small".into();
        completed_small.status = TaskStatus::Completed;
        completed_small.segments = small_segments;
        store.upsert_task(&completed_small).await.unwrap();
        drop(store);

        let reopened = open().await.unwrap();
        assert!(reopened
            .get_task("cancelled-huge")
            .await
            .unwrap()
            .unwrap()
            .segments
            .is_empty());
        assert_eq!(
            reopened
                .get_task("paused-huge")
                .await
                .unwrap()
                .unwrap()
                .segments
                .len(),
            500
        );
        assert_eq!(
            reopened
                .get_task("completed-small")
                .await
                .unwrap()
                .unwrap()
                .segments
                .len(),
            4
        );
        assert_eq!(reopened.list_active_tray_rows().await.unwrap().len(), 1);
    }
}
