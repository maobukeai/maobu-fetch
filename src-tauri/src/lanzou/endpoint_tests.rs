use super::*;
use axum::{
    body::Body,
    extract::State,
    http::{HeaderMap, Response, Uri},
    Router,
};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
#[test]
fn file_and_iframe_must_belong_to_the_exact_share_origin() {
    let share = "https://author.lanzoul.com/s/folder";
    assert_eq!(
        share_page(share, "actual-file", true).unwrap(),
        "https://author.lanzoul.com/actual-file"
    );
    assert_eq!(
        share_page(share, "/fn?sample", false).unwrap(),
        "https://author.lanzoul.com/fn?sample"
    );
    for input in [
        "//other.lanzoul.com/id",
        "https://lanzoul.com.evil.invalid/id",
        "http://author.lanzoul.com/id",
        "https://test@author.lanzoul.com/id",
    ] {
        assert!(share_page(share, input, true).is_err());
        assert!(share_page(share, input, false).is_err());
    }
}

#[test]
fn second_woozooo_api_host_requires_exact_https_attachment_path() {
    let base = "https://author.lanzout.com/file";
    let target = "https://apifile2.woozooo.com/ajaxfile.php?file=7";
    assert_eq!(
        ajax_url(&format!("url:'{target}'"), &HashMap::new(), base).unwrap(),
        target
    );
    for unsupported in [
        "https://apifile2.woozooo.com.invalid/ajaxfile.php",
        "https://extra.apifile2.woozooo.com/ajaxfile.php",
        "https://apifile2.woozooo.com/ajaxsomething.php",
        "https://apifile2.woozooo.com/ajaxfile.php/another-path",
        "https://apifile2.woozooo.com:8443/ajaxfile.php",
        "http://apifile2.woozooo.com/ajaxfile.php",
    ] {
        assert!(ajax_url(&format!("url:'{unsupported}'"), &HashMap::new(), base).is_err());
    }
}

#[test]
fn static_literal_variables_and_official_default_branch_keep_the_actual_endpoint() {
    let base = "https://author.lanzoul.com/fn?synthetic";
    let vars = HashMap::from([
        ("simple".into(), "/ajaxm.php?file=7".into()),
        (
            "domain1".into(),
            "https://apifile.woozooo.com/ajaxfile.php?file=7".into(),
        ),
        (
            "domain2".into(),
            "https://apifile.lanzouw.com/ajaxfile.php?file=7".into(),
        ),
    ]);
    assert!(ajax_url("url:'/ajaxm.php?file=7'", &vars, base)
        .unwrap()
        .contains("/ajaxm.php?file=7"));
    assert!(ajax_url(
        "url:'/ajaxm.php';data:{action:'downprocess',sign:nonce}",
        &vars,
        base
    )
    .unwrap()
    .ends_with("/ajaxm.php"));
    assert!(ajax_url("url:simple", &vars, base)
        .unwrap()
        .contains("/ajaxm.php?file=7"));
    let html="if (typeof(killdnsweb)=='undefined'){dom_ajaxs = domain2;}else{dom_ajaxs=domain1;}\nurl : dom_ajaxs,";
    assert!(ajax_url(html, &vars, base)
        .unwrap()
        .starts_with("https://apifile.lanzouw.com/ajaxfile.php"));
    for html in [
        "url:unresolved,",
        "url:'https://not-official.invalid/ajaxm.php'",
        "url:'https://user:synthetic-secret@apifile.lanzouw.com/ajaxm.php'",
        "url:'javascript:alert(1)'",
        "url:'/ajaxm.php'+unknown",
    ] {
        let error = ajax_url(html, &vars, base).unwrap_err();
        assert!(!error.contains("synthetic-secret"));
    }
}
#[derive(Clone)]
struct StateData {
    api: Arc<AtomicUsize>,
}
async fn respond(State(state): State<StateData>, uri: Uri, headers: HeaderMap) -> Response<Body> {
    let same_host = uri.path().starts_with("/author.lanzoul.com/");
    assert_eq!(
        headers.contains_key("cookie"),
        same_host,
        "only the original share receives its verified session"
    );
    if uri.path().ends_with("/landing") {
        return Response::builder()
            .status(302)
            .header("Location", "https://cdn.example.invalid/verification")
            .body(Body::empty())
            .unwrap();
    }
    if uri.path().ends_with("/verification") {
        return Response::builder()
            .header("Content-Type", "text/html; charset=UTF-8")
            .body(Body::from("<html>Confirm in browser</html>"))
            .unwrap();
    }
    let text = if uri.path().ends_with("/actual-file") {
        "<iframe src='/fn?synthetic'></iframe>".into()
    } else if uri.path().ends_with("/fn") {
        "<script>var domain1='https://apifile.woozooo.com/ajaxfile.php?file=7'; var domain2='https://apifile2.woozooo.com/ajaxfile.php?file=7';var nonce='synthetic';if (typeof(killdnsweb)=='undefined'){dom_ajaxs = domain2;}else{dom_ajaxs=domain1;}\n$.ajax({url : dom_ajaxs,\ndata : {'sign':nonce,'kd':kdns}});</script>".into()
    } else if uri.path() == "/apifile2.woozooo.com/ajaxfile.php" {
        state.api.fetch_add(1, Ordering::Relaxed);
        assert_eq!(uri.query(), Some("file=7"));
        serde_json::json!({"zt":1,"dom":"https://cdn.example.invalid","url":"actual.bin"})
            .to_string()
    } else {
        assert!(
            uri.path().ends_with("/file/actual.bin"),
            "unexpected endpoint {}",
            uri.path()
        );
        "actual file".into()
    };
    Response::new(Body::from(text))
}
#[tokio::test]
async fn production_iframe_resolver_posts_to_declared_official_endpoint_over_real_http() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let api = Arc::new(AtomicUsize::new(0));
    let state = StateData { api: api.clone() };
    let server = tokio::spawn(async move {
        axum::serve(listener, Router::new().fallback(respond).with_state(state))
            .await
            .unwrap();
    });
    let network = crate::cloud_request::CloudRequestContext::new(
        reqwest::Client::new(),
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap(),
        tokio_util::sync::CancellationToken::new(),
    )
    .with_test_endpoint(&base);
    let link = super::super::resolve_lanzou_file_with_session(
        "https://author.lanzoul.com/s/collection",
        "actual-file",
        None,
        Some("session=approved-in-browser"),
        &network,
    )
    .await
    .unwrap();
    assert_eq!(api.load(Ordering::Relaxed), 1);
    assert!(link.url.ends_with("/file/actual.bin"));
    assert_eq!(
        network
            .get(&link.url)
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap(),
        "actual file"
    );
    assert!(file_response(
        &network,
        "https://cdn.example.invalid/landing",
        "https://author.lanzoul.com/actual-file"
    )
    .await
    .unwrap_err()
    .contains("下载网页"));
    server.abort();
}
