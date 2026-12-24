use super::{
    attachment, history, normalize_official_url, public_post, verify, ACCESS, INVALID, NETWORK,
    PROTECTED, RATE_LIMIT, USER_AGENT, WIDGET_LIMIT,
};
use futures_util::{stream, StreamExt};
use reqwest::{header, Client};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashSet, time::Duration};
use url::Url;

pub(super) const MAX_POSTS: usize = 30;

#[derive(Serialize)]
pub(super) struct Post {
    pub url: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    pub attachments: Vec<verify::Attachment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub official_url: Option<String>,
}

impl Post {
    pub(super) fn empty(url: String, title: String) -> Self {
        Self {
            url,
            title,
            date: None,
            attachments: Vec::new(),
            error: None,
            official_url: None,
        }
    }

    fn problem(mut self, reason: &str, official: bool) -> Self {
        self.error = Some(
            reason
                .split_once(": ")
                .map_or(reason, |(_, message)| message)
                .into(),
        );
        if official {
            self.official_url = Some(self.url.clone());
        }
        self
    }
}

pub(super) async fn get_html(
    client: &Client,
    url: &str,
    limit: usize,
) -> Result<String, &'static str> {
    let response = client
        .get(url)
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::ACCEPT, "text/html")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|err| {
            tracing::warn!(
                timeout = err.is_timeout(),
                connect = err.is_connect(),
                request = err.is_request(),
                "telegram public html request failed"
            );
            NETWORK
        })?;
    match response.status().as_u16() {
        200 => super::public_post_http::html(response, limit)
            .await
            .ok_or(NETWORK),
        429 => Err(RATE_LIMIT),
        301..=399 | 401 | 403 | 404 | 410 => Err(ACCESS),
        _ => Err(NETWORK),
    }
}

pub(super) fn original_link(url: &Url) -> String {
    let mut out = url.clone();
    out.set_fragment(None);
    // A Telegram message can carry a thread/comment/timestamp, but no other parameters
    // are needed for the official message handoff.
    let parameters: Vec<_> = url
        .query_pairs()
        .filter(|(key, value)| {
            matches!(key.as_ref(), "single" | "thread" | "comment" | "t")
                && value.len() <= 32
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || matches!(byte, b':' | b'h' | b'm' | b's'))
        })
        .collect();
    out.set_query(None);
    if !parameters.is_empty() {
        out.query_pairs_mut().extend_pairs(parameters);
    }
    out.to_string()
}

async fn inspect_post(client: &Client, input: &str) -> (Post, bool) {
    let mut empty = Post::empty(String::new(), "Telegram 消息".into());
    if input.len() > 2048 {
        return (empty.problem(INVALID, false), false);
    }
    let Some(link) = normalize_official_url(input) else {
        return (empty.problem(INVALID, false), false);
    };
    let post = match public_post(&link) {
        Ok(post) => post,
        Err(reason) if reason == ACCESS => {
            empty.url = original_link(&link);
            return (
                empty.problem(
                    "请在 Telegram 官方客户端或授权窗口打开这条消息，有访问与保存权限时下载附件。",
                    true,
                ),
                false,
            );
        }
        Err(_) => return (empty.problem(INVALID, false), false),
    };
    empty.url = original_link(&link);
    let name = format!("Telegram {}-{}", post.username, post.id);
    empty.title = name.clone();
    let single = link.query_pairs().any(|(key, _)| key == "single");
    let widget_url = format!(
        "{}?embed=1{}",
        post.permalink(),
        if single { "&single=1" } else { "" }
    );
    let html = match get_html(client, &widget_url, WIDGET_LIMIT).await {
        Ok(html) => html,
        Err(reason) if reason == ACCESS => {
            return (
                empty.problem(
                    "Telegram 未公开这条消息的附件，请在官方客户端或授权窗口查看。",
                    true,
                ),
                false,
            )
        }
        Err(reason) => return (empty.problem(reason, true), false),
    };
    let Some(found) = attachment::discover(&html, &post) else {
        return (
            empty.problem(
                "Telegram 未公开这条消息的附件，请在官方客户端或授权窗口查看。",
                true,
            ),
            false,
        );
    };
    if let Some(snippet) = found.snippet {
        empty.title = format!("{name} · {snippet}");
    }
    if found.blocked {
        return (empty.problem(PROTECTED, false), false);
    }
    let listed = found.listed;
    let too_big = found.too_big;
    let document = found.document;
    let document_extra = found.document_extra;
    let truncated = found.items.len() > 12;
    let mut deferred = false;
    let mut temporary = false;
    let mut probes = stream::iter(found.items.into_iter().take(12).enumerate())
        .map(|(index, candidate)| verify::confirm(client, candidate, &name, post.username, index))
        .buffered(4);
    while let Some(result) = probes.next().await {
        match result {
            Ok(attachment) => empty.attachments.push(attachment),
            Err(verify::ProbeFailure::RetryLater) => deferred = true,
            Err(verify::ProbeFailure::Temporary) => temporary = true,
            Err(verify::ProbeFailure::Rejected) => {}
        }
    }
    let post = match empty.attachments.len() {
        _ if deferred => empty.problem("Telegram 暂时限制了附件请求，请稍后重新解析。", true),
        _ if temporary => empty.problem("Telegram 附件暂时无法验证，请检查网络后重新解析。", true),
        0 => {
            let reason = if too_big {
                "这条消息的媒体超过 Telegram 网页公开预览大小上限（通常约 20MB），请通过授权下载获取。".into()
            } else {
                document.map_or_else(
                    || "Telegram 公开页面没有提供可下载附件，请在 Telegram 查看原消息。".into(),
                    |doc| match document_extra {
                        Some(extra) => format!(
                            "Telegram 公开页面仅显示「{doc}」（{extra}），未提供免登录直链，请通过授权窗口或官方客户端下载。"
                        ),
                        None => format!(
                            "Telegram 公开页面仅显示「{doc}」的文件名，请在官方客户端或授权窗口中下载。"
                        ),
                    },
                )
            };
            empty.problem(&reason, true)
        }
        count if count < listed => empty.problem(
            if too_big {
                "部分附件超过 Telegram 网页公开预览大小限制，可通过授权下载获取。"
            } else {
                "部分附件没有公开下载地址，可在 Telegram 原消息中查看。"
            },
            true,
        ),
        _ => empty,
    };
    (post, truncated)
}

/// Shared desktop/JNI entry. The caller supplies a credential-free, no-redirect client.
pub(crate) async fn scan(client: &Client, input: &Value) -> Result<Value, String> {
    if input.get("scope_url").is_some() {
        return history::list(client, input).await;
    }
    let supplied = input["urls"].as_array().ok_or("请粘贴 Telegram 消息链接")?;
    if supplied.is_empty() || supplied.len() > MAX_POSTS {
        return Err(format!("每次可解析 1 至 {MAX_POSTS} 条 Telegram 消息"));
    }
    let mut seen = HashSet::new();
    let links: Vec<_> = supplied
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|link| !link.is_empty() && seen.insert(*link))
        .map(str::to_owned)
        .collect();
    if links.is_empty() {
        return Err("请粘贴 Telegram 消息链接".into());
    }
    let results: Vec<_> = stream::iter(links)
        .map(|link| async move { inspect_post(client, &link).await })
        .buffered(3)
        .collect()
        .await;
    let truncated = results.iter().any(|(_, cut)| *cut);
    let mut posts: Vec<_> = results.into_iter().map(|(post, _)| post).collect();
    let mut seen = HashSet::new();
    for post in &mut posts {
        let had_files = !post.attachments.is_empty();
        post.attachments
            .retain(|file| seen.insert(file.identity.clone()));
        if had_files && post.attachments.is_empty() && post.error.is_none() {
            post.error = Some("这条消息的附件已合并到上方相册或消息".into());
        }
    }
    if truncated {
        Ok(json!({"posts": posts, "truncated": true}))
    } else {
        Ok(json!({"posts": posts}))
    }
}
