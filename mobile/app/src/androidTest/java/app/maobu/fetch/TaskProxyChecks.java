package app.maobu.fetch;

import android.os.Bundle;
import android.util.Base64;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

final class TaskProxyChecks {
    private TaskProxyChecks() {}

    static void run(Bundle result) throws Exception {
        ExecutorService client = Executors.newSingleThreadExecutor();
        try (ServerSocket saved = listen(); ServerSocket next = listen()) {
            String savedUrl = endpoint(saved), nextUrl = endpoint(next);
            EngineSmokeRunner.call("settings_save", "proxy_mode", "manual", "proxy_url", nextUrl,
                    "proxy_username", "global-fixture", "proxy_password", "global-password-fixture");
            JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url",
                    "http://task-proxy-fixture.invalid/sample.bin", "start_paused", true);
            String id = task.getString("id");
            try {
                EngineSmokeRunner.call("task_update_advanced", "id", id, "proxy_override", savedUrl,
                        "proxy_auth", credentials("task-fixture", "saved-password-fixture"));
                probe(client, saved, id, basic("task-fixture:saved-password-fixture"), null);
                probe(client, saved, id, null, JSONObject.NULL);
                probe(client, next, id, null, null);
                probe(client, next, id, basic("draft-fixture:unsaved-password-fixture"),
                        credentials("draft-fixture", "unsaved-password-fixture"));
                probe(client, saved, id, basic("task-fixture:saved-password-fixture"), null);
                JSONArray tasks = (JSONArray) EngineSmokeRunner.call("tasks_list");
                JSONObject current = tasks.getJSONObject(0);
                EngineSmokeRunner.check(tasks.length() == 1 && id.equals(current.getString("id"))
                        && savedUrl.equals(current.getString("proxy_override")) && current.optBoolean("proxy_has_auth")
                        && !current.has("proxy_auth") && "paused".equals(current.getString("status")),
                        "Testing a draft must preserve task and saved proxy settings");
            } finally { EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", false); }
        } finally { client.shutdownNow(); }
        result.putString("result", "Task proxy CONNECT uses only matching task or draft credentials, keeps saved state and redacts failures");
    }

    private static void probe(ExecutorService client, ServerSocket listener, String id, String expected, Object auth) throws Exception {
        Future<String> request = client.submit(() -> receiveConnect(listener));
        String endpoint = endpoint(listener);
        JSONObject response = auth == null
                ? (JSONObject) EngineSmokeRunner.call("task_proxy_test", "id", id, "proxy_override", endpoint)
                : (JSONObject) EngineSmokeRunner.call("task_proxy_test", "id", id, "proxy_override", endpoint, "proxy_auth", auth);
        EngineSmokeRunner.check(java.util.Objects.equals(expected, request.get(5, TimeUnit.SECONDS)),
                "The loopback proxy received the wrong authentication context");
        EngineSmokeRunner.check(!response.getBoolean("success") && !response.optString("error").isEmpty()
                && !response.toString().contains("fixture"), "Proxy failures must omit credentials");
    }

    private static String receiveConnect(ServerSocket listener) throws Exception {
        try (Socket connection = listener.accept(); BufferedReader reader = new BufferedReader(
                new InputStreamReader(connection.getInputStream(), StandardCharsets.US_ASCII))) {
            connection.setSoTimeout(5000);
            String request = reader.readLine();
            EngineSmokeRunner.check(request != null && request.startsWith("CONNECT "), "Expected a real CONNECT request");
            String line, auth = null;
            String prefix = "Proxy-Authorization:";
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                if (line.regionMatches(true, 0, prefix, 0, prefix.length())) auth = line.substring(prefix.length()).trim();
            }
            connection.getOutputStream().write(("HTTP/1.1 407 Proxy Authentication Required\r\n"
                    + "Content-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            return auth;
        }
    }

    private static ServerSocket listen() throws Exception {
        ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
        listener.setSoTimeout(5000);
        return listener;
    }

    private static String endpoint(ServerSocket listener) {
        return "http://127.0.0.1:" + listener.getLocalPort();
    }

    private static JSONObject credentials(String user, String pass) throws Exception {
        return NativeEngine.args("username", user, "password", pass);
    }

    private static String basic(String value) {
        return "Basic " + Base64.encodeToString(value.getBytes(StandardCharsets.US_ASCII), Base64.NO_WRAP);
    }
}
