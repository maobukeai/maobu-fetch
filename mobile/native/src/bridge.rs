use crate::manager::redact_sensitive;
use jni::{
    objects::{GlobalRef, JClass, JObject, JString, JValue},
    sys::jstring,
    JNIEnv, JavaVM,
};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tokio::sync::Notify;

static JVM: OnceLock<(JavaVM, GlobalRef)> = OnceLock::new();
static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
static EVENTS: Mutex<VecDeque<Value>> = Mutex::new(VecDeque::new());
static WAKE: Notify = Notify::const_new();
static STARTUP_RECOVERY: Mutex<Option<crate::models::SelfcheckReport>> = Mutex::new(None);

pub fn publish<T: serde::Serialize>(name: &str, payload: T) -> Result<(), String> {
    let mut payload = serde_json::to_value(payload).map_err(|_| "任务事件编码失败")?;
    if name == "startup-selfcheck" {
        let report: crate::models::SelfcheckReport =
            serde_json::from_value(payload).map_err(|_| "启动检查结果无效")?;
        if report.interrupted_count > 0 || report.dropped_shards > 0 {
            *STARTUP_RECOVERY.lock().map_err(|_| "无法保存启动检查结果")? = Some(report);
        }
        // The startup snapshot reads this until the user dismisses it, independent of the event queue.
        return Ok(());
    }
    if let Some(task) = payload.get_mut("task") {
        if name == "task-updated" {
            crate::diagnostics::record_task_status(task["status"].as_str());
        }
        crate::api::strip_private(task);
    }
    if name.starts_with("settings-") {
        crate::api::strip_settings(&mut payload);
    }
    if name == "task-connections" {
        if let Some(segments) = payload.get_mut("segments").and_then(Value::as_array_mut) {
            for segment in segments.iter_mut().filter_map(Value::as_object_mut) {
                segment.remove("error");
            }
        }
    }
    let mut queue = EVENTS.lock().map_err(|_| "任务事件队列不可用")?;
    if queue.len() >= 128 {
        queue.clear();
        queue.push_back(json!({"name":"resync", "payload":null}));
    }
    queue.push_back(json!({"name":name,"payload":payload}));
    WAKE.notify_one();
    Ok(())
}

pub(crate) fn startup_recovery() -> Result<Value, String> {
    let report = STARTUP_RECOVERY.lock().map_err(|_| "无法读取启动检查结果")?;
    crate::api::encoded(report.as_ref())
}

pub(crate) fn dismiss_startup_recovery() -> Result<Value, String> {
    *STARTUP_RECOVERY.lock().map_err(|_| "无法关闭启动检查提示")? = None;
    Ok(Value::Null)
}

pub async fn events(timeout: u64) -> Result<Value, String> {
    let notified = WAKE.notified();
    tokio::pin!(notified);
    notified.as_mut().enable();
    let drain = || -> Result<Vec<Value>, String> {
        Ok(EVENTS
            .lock()
            .map_err(|_| "任务事件队列不可用")?
            .drain(..)
            .collect())
    };
    let pending = drain()?;
    if !pending.is_empty() {
        return Ok(Value::Array(pending));
    }
    let _ = tokio::time::timeout(Duration::from_millis(timeout.min(30_000)), notified).await;
    Ok(Value::Array(drain()?))
}

pub fn secret(method: &str, input: &str) -> Result<String, String> {
    android_string(method,input).map_err(|_|"无法访问 Android 系统密钥，请解锁设备再重试".into())
}
pub fn android_string(method: &str, input: &str) -> Result<String, String> {
    let (vm, class) = JVM.get().ok_or("Android 服务尚未就绪")?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|_| "无法连接 Android 服务")?;
    let arg = env.new_string(input).map_err(|_| "系统服务参数无效")?;
    let result = env.call_static_method(
        class,
        method,
        "(Ljava/lang/String;)Ljava/lang/String;",
        &[JValue::Object(&arg)],
    );
    let object = match result {
        Ok(value) => value.l().map_err(|_| "系统服务返回无效数据")?,
        Err(_) => {
            env.exception_clear().map_err(|_| "Android 系统服务出错")?;
            return Err("无法访问 Android 系统服务".into());
        }
    };
    let text = JString::from(object);
    let value = env
        .get_string(&text)
        .map_err(|_| "系统服务没有返回数据")?
        .into();
    Ok(value)
}

fn invoke(
    env: &mut JNIEnv,
    class: JClass,
    command: JString,
    payload: JString,
) -> Result<Value, String> {
    if JVM.get().is_none() {
        let vm = env.get_java_vm().map_err(|_| "无法连接 Java 运行时")?;
        let class = env
            .new_global_ref(class)
            .map_err(|_| "无法连接 Android 密钥服务")?;
        let _ = JVM.set((vm, class));
    }
    if RUNTIME.get().is_none() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .map_err(|_| "无法启动下载工作线程")?;
        let _ = RUNTIME.set(runtime);
    }
    let command: String = env.get_string(&command).map_err(|_| "缺少命令名称")?.into();
    let payload: String = env.get_string(&payload).map_err(|_| "缺少调用参数")?.into();
    let payload = serde_json::from_str(&payload).map_err(|_| "调用参数格式无效")?;
    RUNTIME
        .get()
        .ok_or("下载线程未就绪")?
        .block_on(crate::api::dispatch(&command, payload))
}

#[no_mangle]
pub extern "system" fn Java_app_maobu_fetch_NativeEngine_call(
    mut env: JNIEnv,
    class: JClass,
    command: JString,
    payload: JString,
) -> jstring {
    let result = match invoke(&mut env, class, command, payload) {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(error) => json!({"ok":false,"error":redact_sensitive(&error)}),
    };
    match env.new_string(result.to_string()) {
        Ok(value) => value.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}
