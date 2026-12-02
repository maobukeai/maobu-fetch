use super::super::CloudRequestContext;
use axum::{
    body::Body,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::Response,
    routing::any,
    Router,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy)]
pub enum Mode {
    Normal,
    BaiduPcs,
    QuarkSaved,
    SilentHeaders,
    SilentBody,
    DirectOrigin,
    CookieRedirect,
    Pan123Html,
    Pan123JsonAttachment,
    Pan123Empty,
    Pan123WrongRedirect,
    Pan123Denied,
    Pan123AuthRedirect,
}
pub struct StateData {
    pub seen: Mutex<HashMap<String, usize>>,
    pub rejected: AtomicUsize,
    pub mode: Mode,
    pub headers: Mutex<Vec<(String, HeaderMap)>>,
    downloads: AtomicUsize,
}
pub struct ProxyFixture {
    pub address: String,
    pub state: Arc<StateData>,
    handle: tokio::task::JoinHandle<()>,
}
impl ProxyFixture {
    pub fn settings(&self) -> crate::models::AppSettings {
        let mut settings = crate::models::AppSettings::default();
        settings.proxy_mode = "manual".into();
        settings.proxy_url = self.address.clone();
        settings.proxy_username = "fixture-user".into();
        settings.proxy_password = "fixture-password".into();
        settings
    }
    pub fn app_network(&self, cancel: CancellationToken) -> CloudRequestContext {
        crate::manager::cloud_request_context(&self.settings(), None, cancel)
            .unwrap()
            .with_test_endpoint("http://cloud-fixture.invalid")
    }
    pub async fn start(mode: Mode) -> Self {
        let state = Arc::new(StateData {
            seen: Mutex::new(HashMap::new()),
            rejected: AtomicUsize::new(0),
            mode,
            headers: Mutex::new(Vec::new()),
            downloads: AtomicUsize::new(0),
        });
        let router = Router::new()
            .fallback(any(respond))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        Self {
            address: format!("http://{address}"),
            state,
            handle,
        }
    }
    pub fn network(&self, cancel: CancellationToken, password: &str) -> CloudRequestContext {
        let build = |policy| {
            reqwest::Client::builder()
                .no_proxy()
                .proxy(
                    reqwest::Proxy::all(&self.address)
                        .unwrap()
                        .basic_auth("fixture-user", password),
                )
                .redirect(policy)
                .timeout(Duration::from_secs(2))
                .build()
                .unwrap()
        };
        CloudRequestContext::new(
            build(reqwest::redirect::Policy::limited(10)),
            build(reqwest::redirect::Policy::none()),
            cancel,
        )
        .with_test_endpoint("http://cloud-fixture.invalid")
    }
    pub fn require(&self, path: &str) {
        assert!(
            self.state.seen.lock().unwrap().contains_key(path),
            "required cloud phase did not traverse authenticated proxy"
        );
    }
}
impl Drop for ProxyFixture {
    fn drop(&mut self) {
        self.handle.abort();
    }
}
fn body(value: Value) -> Response {
    Response::new(Body::from(value.to_string()))
}
fn redirect() -> Response {
    Response::builder()
        .status(StatusCode::FOUND)
        .header("Location", "https://download.example.invalid/fixture.bin")
        .body(Body::empty())
        .unwrap()
}
async fn respond(
    State(state): State<Arc<StateData>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    // Synthetic credentials only. Nothing from a real user's proxy or accounts is read.
    if matches!(state.mode, Mode::DirectOrigin) {
        assert!(
            headers.get("proxy-authorization").is_none(),
            "direct requests must not contain proxy credentials"
        );
    } else if headers
        .get("proxy-authorization")
        .and_then(|v| v.to_str().ok())
        != Some("Basic Zml4dHVyZS11c2VyOmZpeHR1cmUtcGFzc3dvcmQ=")
    {
        state.rejected.fetch_add(1, Ordering::AcqRel);
        return Response::builder()
            .status(StatusCode::PROXY_AUTHENTICATION_REQUIRED)
            .header("Proxy-Authenticate", "Basic realm=fixture")
            .body(Body::from("proxy authentication required"))
            .unwrap();
    }
    assert_ne!(
        method,
        Method::CONNECT,
        "all fixture endpoints must stay local HTTP; final redirects are not followed"
    );
    *state
        .seen
        .lock()
        .unwrap()
        .entry(uri.path().to_owned())
        .or_default() += 1;
    if matches!(state.mode, Mode::SilentHeaders) {
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    if matches!(state.mode, Mode::SilentBody) {
        return Response::new(Body::from_stream(futures_util::stream::once(async {
            tokio::time::sleep(Duration::from_secs(3)).await;
            Ok::<_, std::convert::Infallible>("{}".as_bytes())
        })));
    }
    route(&state, uri, &headers)
}
fn route(state: &StateData, uri: Uri, headers: &HeaderMap) -> Response {
    let path = uri.path();
    state
        .headers
        .lock()
        .unwrap()
        .push((path.into(), headers.clone()));
    match path{
        "/cloud.example/compressed" => {
            // gzip("share listing"), served even if the request says identity.
            let bytes = [31u8,139,8,0,0,0,0,0,2,255,43,206,72,44,74,85,200,201,44,46,201,204,75,7,0,116,97,28,252,13,0,0,0];
            Response::builder().header("Content-Encoding","gzip").body(Body::from(bytes.to_vec())).unwrap()
        },
        "/pan.baidu.com/share/verify"=>Response::builder().header("Set-Cookie","BDCLND=synthetic-sign; Path=/").body(Body::from(json!({"errno":0,"randsk":"synthetic-sign"}).to_string())).unwrap(),
        "/pan.baidu.com/s/1synthetic"=>Response::new(Body::from(r#"<script>{"share_uk":123,"shareid":456,"sign":"c2lnbg==","timestamp":123,"seckey":"c2lnbg=="}</script>"#)),
        "/pan.baidu.com/share/list"=>body(json!({"errno":0,"list":[{"fs_id":"1","server_filename":"fixture.bin","isdir":0,"size":3}],"total":1,"has_more":0})),
        "/pan.baidu.com/api/sharedownload"=>if matches!(state.mode,Mode::BaiduPcs){body(json!({"errno":-1}))}else{body(json!({"errno":0,"list":[{"dlink":"https://download.example.invalid/baidu"}]}))},
        "/pan.baidu.com/share/transfer"=>body(json!({"errno":0,"extra":{"list":[{"to_fs_id":"2","to":"/fixture.bin","to_server_filename":"fixture.bin"}]}})),
        "/d.pcs.baidu.com/rest/2.0/pcs/file"=>{
            let query:HashMap<_,_>=url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()).into_owned().collect();
            if query.get("method").map(String::as_str)==Some("download"){redirect()}else{body(json!({"errno":-1}))}
        },
        "/drive.quark.cn/1/clouddrive/share/sharepage/token"=>if matches!(state.mode,Mode::CookieRedirect) {
            Response::builder().status(302).header("Location","/redirected").body(Body::empty()).unwrap()
        }else{body(json!({"code":0,"data":{"stoken":"synthetic-sign"}}))},
        "/drive.quark.cn/redirected"=>Response::builder().status(302).header("Location","https://cdn.example.invalid/token").body(Body::empty()).unwrap(),
        "/cdn.example.invalid/token"=>body(json!({"code":0,"data":{"stoken":"synthetic-sign"}})),
        "/drive.quark.cn/secure"=>Response::builder().status(302).header("Location","http://drive.quark.cn/plain").body(Body::empty()).unwrap(),
        "/drive.quark.cn/plain"=>body(json!({"ok":true})),
        "/drive.quark.cn/1/clouddrive/share/sharepage/detail"=>body(json!({"code":0,"data":{"list":[{"fid":"1","file_name":"fixture.bin","dir":false,"file":true,"size":3,"share_fid_token":"synthetic-sign"}],"total":1}})),
        "/drive-pc.quark.cn/1/clouddrive/file/download"=>{
            if matches!(state.mode,Mode::QuarkSaved)&&state.downloads.fetch_add(1,Ordering::AcqRel)==0{body(json!({"code":23018,"message":"size limit"}))}else{body(json!({"code":0,"data":{"download_url":"https://download.example.invalid/quark"}}))}
        },
        "/drive.quark.cn/1/clouddrive/share/sharepage/save"=>body(json!({"code":0,"data":{"task_id":"synthetic-save"}})),
        "/drive.quark.cn/1/clouddrive/task"=>body(json!({"code":0,"data":{"status":2,"save_as_top_fids":["saved"]}})),
        "/api-drive.mypikpak.com/drive/v1/share"=>body(json!({"files":[{"id":"1","name":"fixture.bin","kind":"drive#file","size":"3"}],"next_page_token":""})),
        "/api-drive.mypikpak.com/drive/v1/share/file_info"=>body(json!({"file_info":{"web_content_link":"https://download.example.invalid/pikpak"}})),
        "/www.123684.com/api/share/get"=>body(json!({"code":0,"data":{"InfoList":[{"FileId":1,"FileName":"fixture.bin","Size":3,"Etag":"synthetic","S3KeyFlag":"synthetic","Type":0}],"Total":1,"Next":-1}})),
        "/www.123684.com/api/share/download/info" => pan123::resolved(state.mode),
        "/guest-share-free-download-cdn.123295.com/pan123" => pan123::select(state.mode),
        "/203-0-113-1-v3.pd1.cjjd19.com/guest-share-free-download-cdn.123295.com/pan123" => pan123::file(state.mode),
        "/wwfixture.lanzouq.com/synthetic"=>{
            if headers.get("cookie").and_then(|v|v.to_str().ok()).is_none_or(|value|!value.contains("acw_sc__v2=")){Response::new(Body::from("<script>var arg1='0123456789ABCDEF0123456789ABCDEF01234567';</script>"))}
            else{Response::new(Body::from("<div class=\"n_box_3fn\">fixture.bin</div><iframe src=\"/fn?fixture=1\"></iframe>"))}
        },
        "/wwfixture.lanzouq.com/fn"=>Response::new(Body::from("<script>var sign='synthetic';url:'/ajaxm.php';data:{action:'downprocess',sign:sign,ves:1};</script>")),
        "/wwfixture.lanzouq.com/ajaxm.php"=>body(json!({"zt":1,"dom":"https://cdn.example.invalid","url":"synthetic"})),
        "/cdn.example.invalid/file/synthetic"=>redirect(),
        "/download.example.invalid/fixture.bin"=>Response::builder().header("Content-Type","application/octet-stream").body(Body::from("abc")).unwrap(),
        _=>body(json!({"errno":-1,"code":-1,"message":"synthetic unsupported branch"})),
    }
}

mod pan123 {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    const SELECTOR: &str = "https://guest-share-free-download-cdn.123295.com/pan123";
    const FINAL: &str = "https://203-0-113-1-v3.pd1.cjjd19.com/guest-share-free-download-cdn.123295.com/pan123";

    pub(super) fn resolved(mode: Mode) -> Response {
        if matches!(mode, Mode::Pan123Denied) {
            return body(json!({"code":5112}));
        }
        if matches!(mode, Mode::Pan123AuthRedirect) {
            return Response::builder()
                .status(StatusCode::TEMPORARY_REDIRECT)
                .header("Location", "https://foreign.invalid/pan123-authorization")
                .body(Body::empty())
                .unwrap();
        }
        let mut wrapper = url::Url::parse("https://web-pro2.cjjd18.com/download-v2/").unwrap();
        wrapper.query_pairs_mut().append_pair("params", &STANDARD.encode(SELECTOR));
        body(json!({"code":0,"data":{"DownloadURL":wrapper.to_string()}}))
    }

    pub(super) fn select(mode: Mode) -> Response {
        let link = if matches!(mode, Mode::Pan123WrongRedirect) {
            "https://foreign.invalid/file"
        } else {
            FINAL
        };
        Response::builder()
            .status(210)
            .header("Content-Type", "application/json; charset=utf-8")
            .body(Body::from(json!({"code":0,"data":{"redirect_url":link}}).to_string()))
            .unwrap()
    }

    pub(super) fn file(mode: Mode) -> Response {
        if matches!(mode, Mode::Pan123Html) {
            return Response::builder().header("Content-Type", "text/html")
                .body(Body::from("<html>请登录</html>")).unwrap();
        }
        if matches!(mode, Mode::Pan123Empty) {
            return Response::builder()
                .header("Content-Disposition", "attachment; filename=fixture.bin")
                .header("Content-Length", "0")
                .body(Body::empty())
                .unwrap();
        }
        Response::builder()
            .status(206)
            .header("Content-Type", if matches!(mode, Mode::Pan123JsonAttachment) { "application/json" } else { "binary/octet-stream" })
            .header("Content-Disposition", "attachment; filename=fixture.bin")
            .header("Content-Range", "bytes 0-0/3")
            .header("Content-Length", "1")
            .body(Body::from("a"))
            .unwrap()
    }
}
