use crate::{manager::SharedManager, media_platforms::{xhs_media_address, xhs_media_referer}};
use reqwest::{header, redirect::Policy, Client, Response};
use serde_json::{json, Value};
use std::time::Duration;
use url::Url;

#[path = "../../../src-tauri/src/media_platforms/public_post_http.rs"]
mod public_post_http;

const ORIGIN: &str = "https://www.rednote.com/";
const USER_AGENT: &str = "MaobuFetch/Android";

fn trusted_image(url: &Url) -> bool {
    public_post_http::secure(url) && xhs_media_address(url.as_str()).is_some()
        && xhs_media_referer(url.as_str()) == ORIGIN
}

pub(crate) async fn prepare(manager: &SharedManager, image: &str) -> Result<Value, String> {
    let url = Url::parse(image).map_err(|_| "小红书图片地址无效")?;
    let client = crate::manager::build_client_with_redirect_policy(&manager.settings().await, Policy::none())?;
    tokio::time::timeout(Duration::from_secs(20), read_picture(&client, url)).await
        .map_err(|_| "读取小红书图片超时，请检查网络后重试")?
}

async fn read_picture(client: &Client, mut url: Url) -> Result<Value, String> {
    for _ in 0..=3 {
        if !trusted_image(&url) {
            return Err("小红书图片没有返回官方资源地址，请重新解析原帖".into());
        }
        let response = match request(client, &url, true).await {
            Ok(response) if !matches!(response.status().as_u16(), 400 | 405 | 416 | 501) => response,
            _ => request(client, &url, false).await.map_err(|error| {
                if error.is_timeout() {
                    "读取小红书图片超时，请检查网络后重试"
                } else if error.is_connect() {
                    "无法连接小红书图片服务器，请检查网络后重试"
                } else {
                    "小红书图片连接中断，请检查网络后重试"
                }
            })?,
        };
        if response.status().is_redirection() {
            url = response.headers().get(header::LOCATION).and_then(|value| value.to_str().ok())
                .and_then(|target| url.join(target).ok()).ok_or("小红书图片未返回有效地址")?;
            continue;
        }
        let (bytes, _) = public_post_http::prefix(response, None).await
            .ok_or("小红书未返回完整图片信息，请重新解析原帖")?;
        let extension = public_post_http::image_extension(&bytes).or_else(|| {
            (bytes.get(4..8) == Some(b"ftyp") && matches!(bytes.get(8..12), Some(b"heic" | b"heix" | b"hevc" | b"hevx")))
                .then_some("heic")
        }).ok_or("小红书没有返回可识别的图片，请重新打开原帖")?;
        return Ok(json!({"url":url.as_str(),"extension":extension,"headers":{"Referer":ORIGIN,"User-Agent":USER_AGENT}}));
    }
    Err("小红书图片地址跳转次数过多，请重新解析原帖".into())
}

async fn request(client: &Client, url: &Url, range: bool) -> Result<Response, reqwest::Error> {
    let request = client.get(url.clone())
        .header(header::REFERER, ORIGIN)
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::ACCEPT_ENCODING, "identity")
        .timeout(Duration::from_secs(8));
    if range { request.header(header::RANGE, "bytes=0-31").send().await }
    else { request.send().await }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_picture_addresses_cannot_leave_the_rednote_cdn() {
        for (value, expected) in [
            ("https://sns-web-i10.rednotecdn.com/file", true),
            ("https://rednotecdn.com.other.invalid/file", false),
            ("http://sns-web-i10.rednotecdn.com/file", false),
            ("https://user@rednotecdn.com/file", false),
            ("https://rednotecdn.com:444/file", false),
            ("https://rednotecdn.com/file#fragment", false),
            ("https://sns-web-i10.xhscdn.com/file", false),
        ] {
            assert_eq!(trusted_image(&Url::parse(value).unwrap()), expected);
        }
    }
}
