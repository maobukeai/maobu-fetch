package app.maobu.fetch;

import android.content.Context;
import android.os.SystemClock;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

final class MobileQueueActionChecks {
    private MobileQueueActionChecks() {}

    static void run(Context context, LoopbackMedia http) throws Exception {
        verifyAnchoredQueue(http);
        long schedule = System.currentTimeMillis() + 180_000;
        JSONObject scheduled = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/queue-later.bin"),
                "filename", "queue-later.bin", "scheduled_at", schedule);
        String scheduledId = scheduled.getString("id");
        try {
            JSONObject reason = (JSONObject) EngineSmokeRunner.call("task_wait_reason", "id", scheduledId);
            EngineSmokeRunner.check("waiting-scheduled-time".equals(reason.getString("kind"))
                    && Long.toString(schedule).equals(reason.getString("scheduled_at")), "计划等待理由与真实计划时间不一致");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", scheduledId, "deleteFiles", false);
        }

        http.serve("/action-edit.bin", new byte[] {1, 3, 5, 7});
        JSONObject pending = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/action-edit.bin"),
                "filename", "action-edit.bin", "start_paused", true);
        String id = pending.getString("id");
        try {
            JSONObject reason = (JSONObject) EngineSmokeRunner.call("task_wait_reason", "id", id);
            EngineSmokeRunner.check("paused".equals(reason.getString("kind")), "暂停任务应返回真实等待原因");
            EngineSmokeRunner.check("none".equals(DownloadDirectories.completionAction(context, id)), "完成动作默认无额外操作");
            DownloadDirectories.updateCompletionAction(context, id, "open");
            EngineSmokeRunner.check("open".equals(DownloadDirectories.completionAction(context, id)), "编辑与读取应共享现有任务偏好");
            DownloadDirectories.updateCompletionAction(context, id, "none");
            EngineSmokeRunner.call("task_action", "id", id, "action", "resume");
            File output = EngineSmokeRunner.awaitFile(id);
            try {
                DownloadDirectories.updateCompletionAction(context, id, "export");
                throw new AssertionError("已完成任务被重新设置了完成动作");
            } catch (Exception expected) {
                EngineSmokeRunner.check(expected.getMessage() != null && expected.getMessage().contains("已完成"),
                        "已完成任务应拒绝修改动作");
            }
            EngineSmokeRunner.check(output.length() == 4 && "none".equals(DownloadDirectories.completionAction(context, id)),
                    "拒绝修改后应保留成品与原动作");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
            DownloadDirectories.forgetTask(context, id);
        }
    }

    private static void verifyAnchoredQueue(LoopbackMedia http) throws Exception {
        long start = System.currentTimeMillis() + 180_000;
        List<String> fixtures = new ArrayList<>();
        try {
            String source = addFixture(http, fixtures, "anchor-source.bin", 247, start, false);
            String other = addFixture(http, fixtures, "anchor-other.bin", 248, start, false);
            String anchor = addFixture(http, fixtures, "anchor-target.bin", 247, start, false);
            String paused = addFixture(http, fixtures, "anchor-paused.bin", 247, 0, true);
            long otherPosition = readTask(other).getLong("queue_position");
            long pausedPosition = readTask(paused).getLong("queue_position");

            expectPlacement(source, paused, 247, "after", "stale");
            expectPlacement(source, other, 247, "before", "stale");
            expectPlacement(source, anchor, 247, "after", "moved");
            JSONObject moved = readTask(source);
            long position = moved.getLong("queue_position");
            EngineSmokeRunner.check(position > readTask(anchor).getLong("queue_position")
                            && "scheduled".equals(moved.getString("status")) && moved.getLong("scheduled_at") == start
                            && moved.getInt("priority") == 247,
                    "移动后应保留优先级、计划启动时间与状态");
            awaitPositionEvent(source, position);
            expectPlacement(source, anchor, 247, "after", "unchanged");
            expectPlacement(source, anchor, 247, "before", "moved");
            EngineSmokeRunner.check(readTask(source).getLong("queue_position") < readTask(anchor).getLong("queue_position")
                            && readTask(other).getLong("queue_position") == otherPosition
                            && readTask(paused).getLong("queue_position") == pausedPosition,
                    "改变目标相对位置不得更新暂停任务或其他优先级的位置");

            EngineSmokeRunner.call("queue_priority_batch", "ids", new JSONArray().put(source).put(anchor),
                    "action", "set", "priority", 249);
            expectPlacement(source, anchor, 247, "after", "stale");
        } finally {
            for (String id : fixtures) EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", false);
        }
    }

    private static String addFixture(LoopbackMedia http, List<String> fixtures, String name,
                                     int priority, long start, boolean paused) throws Exception {
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/" + name),
                "filename", name, "priority", priority, "scheduled_at", start > 0 ? start : JSONObject.NULL,
                "start_paused", paused);
        String id = task.getString("id");
        fixtures.add(id);
        return id;
    }

    private static JSONObject readTask(String id) throws Exception {
        JSONArray tasks = (JSONArray) EngineSmokeRunner.call("tasks_list");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject item = tasks.getJSONObject(i);
            if (id.equals(item.optString("id"))) return item;
        }
        throw new AssertionError("无法读取原队列任务");
    }

    private static void expectPlacement(String id, String anchor, int priority, String placement, String status) throws Exception {
        JSONObject reply = (JSONObject) EngineSmokeRunner.call("queue_reorder", "id", id, "anchor_id", anchor,
                "expected_priority", priority, "placement", placement);
        EngineSmokeRunner.check(status.equals(reply.optString("status")), "队列移动返回错误状态: " + reply);
    }

    private static void awaitPositionEvent(String id, long position) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 2000;
        while (SystemClock.elapsedRealtime() < deadline) {
            JSONArray batch = (JSONArray) EngineSmokeRunner.call("events", "timeoutMs", 200);
            for (int i = 0; i < batch.length(); i++) {
                JSONObject item = batch.getJSONObject(i);
                if (!"queue-position-updated".equals(item.optString("name"))) continue;
                JSONArray positions = item.getJSONArray("payload");
                for (int j = 0; j < positions.length(); j++) {
                    JSONObject patch = positions.getJSONObject(j);
                    if (id.equals(patch.optString("id"))) {
                        EngineSmokeRunner.check(patch.length() == 2 && patch.getLong("queue_position") == position,
                                "队列事件应只回传任务 ID 和实际位置");
                        return;
                    }
                }
            }
        }
        throw new AssertionError("未收到队列位置增量事件");
    }
}
