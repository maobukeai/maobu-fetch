use super::*;
use crate::store::mobile_queue::{
    QueueMoveOutcome, QueuePlacement, QueuePriorityChange, QueuePriorityUpdate,
};

impl DownloadManager {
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
        let (first, second) = if id < anchor {
            (id, anchor)
        } else {
            (anchor, id)
        };
        let _first_lock = self.task_operation(first).await.lock_owned().await;
        let _second_lock = self.task_operation(second).await.lock_owned().await;
        let outcome = self
            .store
            .place_waiting_task(id, anchor, placement, expected_priority)
            .await?;
        if let QueueMoveOutcome::Moved(ref updates) = outcome {
            let _ = self.app.emit("queue-position-updated", updates);
            self.dispatcher.notify_waiters();
        }
        Ok(outcome)
    }

    pub(crate) async fn update_selected_queue_priority(
        &self,
        mut ids: Vec<String>,
        change: QueuePriorityChange,
    ) -> Result<Vec<QueuePriorityUpdate>, String> {
        // Follow the task-operation lock used by dispatch, pause, remove and archive.
        // Concurrent batches take the same ordering; no batch starts or stops a worker.
        ids.sort_unstable();
        let mut locks = Vec::with_capacity(ids.len());
        for id in &ids {
            locks.push(self.task_operation(id).await.lock_owned().await);
        }
        let updated = self.store.set_selected_queue_priority(&ids, change).await?;
        if !updated.is_empty() {
            let runtime = self.task_runtime.read().await;
            for patch in &updated {
                if let Some(options) = runtime.get(&patch.id) {
                    options.priority.store(patch.priority, Ordering::Relaxed);
                }
                self.bandwidth_scheduler
                    .set_priority(&patch.id, patch.priority);
            }
            let _ = self.app.emit("queue-priority-updated", &updated);
            self.dispatcher.notify_waiters();
        }
        Ok(updated)
    }
}
