use crate::{
    cloud_pagination::{self as paging, Context, Entry, Page, PageKey, Source},
    cloud_request::{CloudRequest, CloudRequestContext},
    pan123::{
        parse_pan123_url, Pan123FileItem, Pan123ShareInfo, PAN123_API_BASE, PAN123_USER_AGENT,
    },
};

struct Pan123SessionSource<'a> {
    context: Context,
    share_key: &'a str,
    password: &'a str,
    referer: &'a str,
    credential: &'a str,
}

fn attach_credential(mut req: CloudRequest, credential: &str, target_url: &str) -> CloudRequest {
    let trimmed = credential.trim();
    if trimmed.is_empty() {
        return req;
    }
    if crate::media_cookies::is_netscape_format(trimmed)
        || (trimmed.contains('=') && !trimmed.starts_with("Bearer"))
    {
        req = req.header("Cookie", trimmed);
        let scoped = crate::media_cookies::header_for_url(trimmed, PAN123_API_BASE, target_url);
        if let Some(tok) = extract_bearer_token(&scoped) {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
    } else {
        let tok = trimmed.trim_start_matches("Bearer ").trim();
        if !tok.is_empty() {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
    }
    req
}

fn extract_bearer_token(cookie_header: &str) -> Option<&str> {
    cookie_header.split(';').find_map(|pair| {
        let (name, value) = pair.trim().split_once('=')?;
        if !name.eq_ignore_ascii_case("token") && !name.eq_ignore_ascii_case("authorization") {
            return None;
        }
        let token = value
            .trim()
            .strip_prefix("Bearer ")
            .unwrap_or(value.trim())
            .trim();
        (!token.is_empty()).then_some(token)
    })
}

impl Source for Pan123SessionSource<'_> {
    fn context(&self) -> &Context {
        &self.context
    }

    async fn page(&mut self, folder: &str, key: PageKey) -> Result<Page, String> {
        let endpoint = format!("{}/share/get", self.context.base);
        let request = self
            .context
            .get(&endpoint)
            .query(&[
                ("limit", "100".to_owned()),
                ("next", key.token.clone().unwrap_or_else(|| "0".into())),
                ("page", key.number.to_string()),
                ("orderBy", "share_id".into()),
                ("orderDirection", "desc".into()),
                ("shareKey", self.share_key.into()),
                ("SharePwd", self.password.into()),
                ("parentFileId", folder.into()),
            ])
            .header("Referer", self.referer)
            .header("Platform", "web")
            .header("App-Version", "3");
        let request = attach_credential(request, self.credential, &endpoint);
        let value = self.context.json(request).await?;
        let code = value.get("code").and_then(paging::signed).unwrap_or(-1);
        if matches!(code, 5103 | 50001 | 50002 | 401) {
            return Err("NEED_PASS_CODE".into());
        }
        if code == 5112 {
            return Err(
                "这个 123 云盘分享要求登录或付费权限。请返回链接，点“在分享页中选择下载”，在 123 云盘官方页面登录有权限的账号后重试。"
                    .into(),
            );
        }
        if code != 0 {
            return Err(self
                .context
                .incomplete("123云盘接口拒绝目录读取，请检查分享权限或提取码"));
        }
        let data = value
            .get("data")
            .ok_or_else(|| self.context.incomplete("目录响应缺少 data"))?;
        let list = data
            .get("InfoList")
            .and_then(|v| v.as_array())
            .ok_or_else(|| self.context.incomplete("目录响应缺少 InfoList"))?;
        let total = paging::optional_number(
            &self.context,
            data.get("Total")
                .or_else(|| data.get("total"))
                .or_else(|| data.get("TotalCount")),
        )?;
        let returned = data.get("Next").or_else(|| data.get("next"));
        if returned.is_some_and(|value| !value.is_null() && paging::text(value).is_none()) {
            return Err(self.context.incomplete("目录分页游标无效"));
        }
        let terminal =
            returned.is_some_and(|v| v.as_i64() == Some(-1) || v.as_str() == Some("-1"));
        let token = returned
            .and_then(paging::text)
            .filter(|value| value != "-1" && value != "0" && !value.is_empty());
        let next = paging::numbered_next(
            &self.context,
            &key,
            paging::unique_count(list, "FileId"),
            total,
            if terminal {
                Some(false)
            } else if token.is_some() {
                Some(true)
            } else {
                None
            },
            token,
        )?;
        let entries = list
            .iter()
            .map(|raw| Entry {
                id: raw.get("FileId").and_then(paging::text).unwrap_or_default(),
                name: raw
                    .get("FileName")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .into(),
                folder: raw.get("Type").and_then(paging::number) == Some(1),
                size: raw.get("Size").and_then(paging::number).unwrap_or(0),
                path: String::new(),
                raw: raw.clone(),
            })
            .collect();
        Ok(Page {
            omitted: 0,
            entries,
            next,
            total,
        })
    }
}

pub(super) async fn inspect_with_session(
    share_url: &str,
    pass_code: Option<&str>,
    credential: &str,
    network: &CloudRequestContext,
) -> Result<Pan123ShareInfo, String> {
    let network = network
        .with_user_agent(PAN123_USER_AGENT)
        .with_cookie_source(PAN123_API_BASE);
    network
        .run(
            "123云盘",
            inspect_impl(share_url, pass_code, credential, &network),
        )
        .await
}

async fn inspect_impl(
    share_url: &str,
    pass_code: Option<&str>,
    credential: &str,
    network: &CloudRequestContext,
) -> Result<Pan123ShareInfo, String> {
    let parsed =
        parse_pan123_url(share_url).ok_or_else(|| "无法识别的 123云盘分享链接".to_string())?;
    let effective_pwd = pass_code
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned)
        .or(parsed.pass_code.clone());
    let mut referer = url::Url::parse(share_url).map_err(|_| "无法识别的 123云盘分享链接")?;
    referer.set_query(None);
    referer.set_fragment(None);

    let mut source = Pan123SessionSource {
        context: Context::new(
            network.client(),
            PAN123_API_BASE,
            network.cancel().clone(),
            "123云盘",
        )
        .with_user_agent(network.user_agent())
        .with_network(network.clone()),
        share_key: &parsed.share_key,
        password: effective_pwd.as_deref().unwrap_or(""),
        referer: referer.as_str(),
        credential,
    };
    let entries = match paging::collect(&mut source, "0").await {
        Ok(entries) => entries,
        Err(error) if error == "NEED_PASS_CODE" => {
            return Ok(Pan123ShareInfo {
                share_key: parsed.share_key,
                share_url: share_url.into(),
                title: "123云盘加密分享".into(),
                is_folder: false,
                requires_password: true,
                files: Vec::new(),
            })
        }
        Err(error) => return Err(error),
    };
    build_share_info(parsed.share_key, share_url, entries)
}

fn build_share_info(
    share_key: String,
    share_url: &str,
    entries: Vec<Entry>,
) -> Result<Pan123ShareInfo, String> {
    let is_folder = entries.iter().any(|entry| entry.folder)
        || entries.iter().filter(|entry| !entry.folder).count() > 1;
    let title = entries
        .iter()
        .find(|entry| entry.folder)
        .map(|entry| entry.name.clone())
        .unwrap_or_else(|| "123云盘分享".into());
    let mut files = Vec::new();
    for entry in entries.into_iter().filter(|entry| !entry.folder) {
        let id = entry
            .id
            .parse::<i64>()
            .map_err(|_| "123云盘文件列表未完整：文件标识无效")?;
        files.push(Pan123FileItem {
            id,
            name: entry.name,
            size: entry.size,
            size_formatted: format_bytes(entry.size),
            etag: entry
                .raw
                .get("Etag")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .into(),
            s3_key_flag: entry
                .raw
                .get("S3KeyFlag")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .into(),
            kind: "file".into(),
        });
    }
    Ok(Pan123ShareInfo {
        share_key,
        share_url: share_url.into(),
        title,
        is_folder,
        requires_password: false,
        files,
    })
}

fn format_bytes(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else if bytes >= 1024 * 1024 {
        format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.2} KB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}
