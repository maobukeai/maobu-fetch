use super::{document_id, extract_xiaohongshu_note_id, share};
use serde_json::Value;
use url::Url;

pub(crate) fn rednote_start(input: &str) -> Option<(Url, String)> {
    let mut url = Url::parse(input).ok()?;
    if url.scheme() == "http" && url.port().is_none() {
        url.set_scheme("https").ok()?;
    }
    let id = share::rednote_host(&url)
        .then(|| extract_xiaohongshu_note_id(url.as_str()))??;
    url.set_fragment(None);
    Some((url, id))
}

pub(crate) fn read_rednote_capture(input: &str, captured: &Value) -> Result<Option<Value>, String> {
    let Some((source, id)) = rednote_start(input) else {
        return Ok(None);
    };
    let Some(page) = captured["page"]
        .as_str()
        .and_then(|page| Url::parse(page).ok())
        .filter(|url| share::official(url) && share::rednote_host(url))
    else {
        return Ok(None);
    };
    share::check_destination(&page)?;
    if captured["id"].as_str() != Some(&id)
        || extract_xiaohongshu_note_id(page.as_str()).as_ref() != Some(&id)
    {
        return Ok(None);
    }
    let note = &captured["note"];
    if document_id(note) != Some(&id) {
        return Ok(None);
    }
    share::result_from_note(note, &source).map(|mut result| {
        result["anonymous"] = Value::Bool(true);
        Some(result)
    })
}

#[cfg(target_os = "windows")]
pub(crate) async fn probe_rednote_guest(
    app: &tauri::AppHandle,
    input: &str,
    proxy: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Option<Value>, String> {
    let Some((page, id)) = rednote_start(input) else {
        return Ok(None);
    };
    let script = include_str!("../../../../mobile/app/src/main/assets/rednote-post.js")
        .replace("__MAOBU_REDNOTE_ID__", &id);
    let result = crate::media_platforms::douyin_guest_webview::public_dom(
        app, &page, proxy, cancel,
        |url| share::official(url) && share::rednote_host(url), &script,
    ).await?;
    match result {
        Some(captured) => read_rednote_capture(input, &captured),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn localized_note_captures_only_its_own_files_and_keeps_share_parameters() {
        let source = "https://www.rednote.com/en/discovery/item/abc123?xsec_token=fixture%3D&xsec_source=share";
        let (page, id) = rednote_start(source).unwrap();
        assert_eq!(page.as_str(), source);
        assert_eq!(id, "abc123");
        assert_eq!(rednote_start("https://rednote.com/zh-HK/explore/abc123/").unwrap().1, id);
        assert!(rednote_start("https://rednote.com/en/login?redirect=/explore/abc123").is_none());
        assert!(rednote_start("https://rednote.com.example.test/en/discovery/item/abc123").is_none());
        assert!(rednote_start("https://www.rednote.com:444/en/discovery/item/abc123").is_none());
        assert!(rednote_start("https://user@www.rednote.com/en/discovery/item/abc123").is_none());
        assert!(rednote_start("https://www.rednote.com/en/discovery/item/abc123/other").is_none());

        let mut captured=json!({"id":"abc123", "page":"https://www.rednote.com/zh/discovery/item/abc123",
            "note":{"noteId":"abc123","type":"normal","imageList":[
                {"urlDefault":"http://sns-web-i10.rednotecdn.com/one.webp?keep=raw%2F"},
                {"urlDefault":"https://sns-web-i10.rednotecdn.com/two.webp"},
                {"urlDefault":"https://rednotecdn.com.foreign.test/three.webp"}
            ]}});
        let result=read_rednote_capture(source,&captured).unwrap().unwrap();
        assert_eq!(result["anonymous"],true);
        assert_eq!(result["formats"].as_array().unwrap().len(),2);
        assert_eq!(result["formats"][0]["url"],"https://sns-web-i10.rednotecdn.com/one.webp?keep=raw%2F");
        assert_eq!(result["formats"][1]["format_id"],"image-1");
        assert_eq!(result["webpage_url"],source);
        captured["page"]=json!("https://www.rednote.com/en/discovery/item/other");
        assert!(read_rednote_capture(source,&captured).unwrap().is_none());
        captured["page"]=json!("https://www.rednote.com/en/login");
        assert_eq!(read_rednote_capture(source,&captured).unwrap_err(),share::XHS_ACCESS);
        captured["page"]=json!("https://www.xiaohongshu.com/discovery/item/abc123");
        assert!(read_rednote_capture(source,&captured).unwrap().is_none());
    }
}
