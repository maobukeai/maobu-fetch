use crate::diagnostics::{self, Event as DiagnosticEvent, Severity};
use jni_verifier::{
    errors::ThrowRuntimeExAndDefault,
    objects::{JClass, JObject},
    EnvUnowned,
};
use std::{
    ffi::CString,
    os::raw::{c_char, c_int},
    sync::Once,
};
use tracing::{
    span::{Attributes, Id, Record},
    Event, Level, Metadata, Subscriber,
};

#[link(name = "log")]
extern "C" {
    fn __android_log_write(prio: c_int, tag: *const c_char, text: *const c_char) -> c_int;
}

const ANDROID_LOG_WARN: c_int = 5;
const ANDROID_LOG_ERROR: c_int = 6;
static TRACING_INIT: Once = Once::new();

/// Install the application class loader before librqbit creates an HTTPS tracker client.
#[no_mangle]
pub extern "system" fn Java_app_maobu_fetch_NativeEngine_initTrust<'local>(
    mut env: EnvUnowned<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
) {
    env.with_env(|env| rustls_platform_verifier::android::init_with_env(env, context))
        .resolve::<ThrowRuntimeExAndDefault>();
}

/// 输出应用自有模块的警告和错误，只引用预定义事件类型与源代码行号。
pub fn init_android_tracing() {
    TRACING_INIT.call_once(|| {
        let _ = tracing::subscriber::set_global_default(AndroidLogcatSubscriber);
    });
}

struct AndroidLogcatSubscriber;

fn diagnostic_event(meta: &Metadata<'_>) -> Option<DiagnosticEvent> {
    let severity = match *meta.level() {
        Level::WARN => Severity::Warning,
        Level::ERROR => Severity::Error,
        _ => return None,
    };
    DiagnosticEvent::trace(meta.target(), severity, meta.line())
}

impl Subscriber for AndroidLogcatSubscriber {
    fn enabled(&self, meta: &Metadata<'_>) -> bool {
        diagnostic_event(meta).is_some()
    }

    fn new_span(&self, _span: &Attributes<'_>) -> Id {
        Id::from_u64(1)
    }
    fn record(&self, _span: &Id, _values: &Record<'_>) {}
    fn record_follows_from(&self, _span: &Id, _follows: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let Some(diagnostic) = diagnostic_event(event.metadata()) else {
            return;
        };
        diagnostics::record(diagnostic);
        let (_, label) = diagnostic.label();
        let line = format!("{label} (行 {})", event.metadata().line().unwrap_or(0));
        let prio = match *event.metadata().level() {
            Level::ERROR => ANDROID_LOG_ERROR,
            _ => ANDROID_LOG_WARN,
        };
        if let (Ok(tag), Ok(msg)) = (CString::new("MaobuBT"), CString::new(line)) {
            unsafe {
                __android_log_write(prio, tag.as_ptr(), msg.as_ptr());
            }
        }
    }

    fn enter(&self, _span: &Id) {}
    fn exit(&self, _span: &Id) {}
}
