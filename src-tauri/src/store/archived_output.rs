use super::*;

pub(super) fn key(id: &str) -> String {
    format!("archived-output:{id}")
}

fn identity(task: &DownloadTask) -> Result<String, String> {
    serde_json::to_string(&(&task.destination, &task.file_name, task.completed_at))
        .map_err(|e| format!("记录归档文件信息失败：{e}"))
}

impl Store {
    pub(crate) async fn retained_archive_output(
        &self,
        task: &DownloadTask,
    ) -> Result<Option<bool>, String> {
        if task.status != TaskStatus::Cancelled {
            return Ok(None);
        }
        let stored: Option<String> = self
            .connection
            .lock()
            .await
            .query_row(
                "SELECT value FROM app_state WHERE key=?1",
                [key(&task.id)],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("读取归档文件信息失败：{e}"))?;
        let expected = identity(task)?;
        Ok(stored.map(|value| value == expected))
    }

    pub(crate) async fn save_archive(
        &self,
        task: &DownloadTask,
        retain_output: bool,
    ) -> Result<(), String> {
        let mut connection = self.connection.lock().await;
        let transaction = connection.transaction().map_err(|e| e.to_string())?;
        Self::upsert_with(&transaction, task)?;
        let marker = key(&task.id);
        let value = if retain_output {
            identity(task)?
        } else {
            "null".into()
        };
        transaction
            .execute(
                "INSERT OR REPLACE INTO app_state(key,value) VALUES(?1,?2)",
                params![marker, value],
            )
            .map_err(|e| format!("保存归档文件信息失败：{e}"))?;
        transaction
            .commit()
            .map_err(|e| format!("归档任务失败：{e}"))
    }
}
