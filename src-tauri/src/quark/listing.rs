use super::QuarkFileItem;
use crate::cloud_pagination::{self as paging, Context, Entry, Page, PageKey, Source};
use serde_json::Value;
use tokio_util::sync::CancellationToken;
pub(super) struct QuarkSource<'a> {
    pub context: Context,
    pub pwd_id: &'a str,
    pub stoken: &'a str,
    pub cookie: Option<&'a str>,
    pub allow_visible: bool,
}
impl Source for QuarkSource<'_> {
    fn context(&self) -> &Context {
        &self.context
    }
    async fn page(&mut self, folder: &str, key: PageKey) -> Result<Page, String> {
        let mut request = self
            .context
            .get(format!(
                "{}/1/clouddrive/share/sharepage/detail",
                self.context.base
            ))
            .query(&[
                ("pwd_id", self.pwd_id.to_owned()),
                ("stoken", self.stoken.to_owned()),
                ("pdir_fid", folder.to_owned()),
                ("_page", key.number.to_string()),
                ("_size", "100".into()),
            ])
            .header("Referer", "https://pan.quark.cn/");
        if let Some(cookie) = self.cookie {
            request = request.header("Cookie", cookie);
        }
        let value = self.context.json(request).await?;
        let status = value
            .get("code")
            .and_then(paging::signed)
            .ok_or_else(|| self.context.incomplete("目录响应状态字段无效"))?;
        if status != 0 {
            return Err(self
                .context
                .incomplete("夸克接口拒绝目录读取，请检查分享权限和登录状态"));
        }
        let data = value
            .get("data")
            .ok_or_else(|| self.context.incomplete("目录响应缺少 data"))?;
        let list = data
            .get("list")
            .and_then(|v| v.as_array())
            .ok_or_else(|| self.context.incomplete("目录响应缺少 list"))?;
        let total = paging::optional_number(
            &self.context,
            data.get("total")
                .or_else(|| value.get("metadata")?.get("_total")),
        )?;
        let more = paging::optional_flag(&self.context, data.get("has_more"))?;
        let count = paging::unique_count(list, "fid");
        let omitted =
            reported_omissions(value.get("metadata"), key.number, total, list.len(), count);
        if omitted > 0 && !self.allow_visible {
            return Err(self.context.incomplete("目录分页未返回全部条目"));
        }
        let next = paging::numbered_next(&self.context, &key, count + omitted, total, more, None)
            .map_err(|error| match total {
            Some(total) => format!(
                "{error}（第 {} 页收到 {count} 条，网盘声明目录共 {total} 条）",
                key.number
            ),
            None => error,
        })?;
        let entries = list
            .iter()
            .map(|raw| Entry {
                id: raw.get("fid").and_then(paging::text).unwrap_or_default(),
                name: raw
                    .get("file_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .into(),
                folder: raw.get("dir").and_then(paging::flag) == Some(true)
                    || raw.get("file").and_then(paging::flag) == Some(false)
                    || raw.get("is_dir").and_then(paging::flag) == Some(true)
                    || raw.get("obj_type").and_then(|v| v.as_str()) == Some("dir")
                    || raw.get("format_type").and_then(|v| v.as_str()) == Some("dir"),
                size: raw.get("size").and_then(paging::number).unwrap_or(0),
                path: String::new(),
                raw: raw.clone(),
            })
            .collect();
        Ok(Page {
            entries,
            next,
            total,
            omitted,
        })
    }
}

fn reported_omissions(
    metadata: Option<&Value>,
    page: u32,
    total: Option<u64>,
    rows: usize,
    unique: usize,
) -> usize {
    let Some((metadata, total)) = metadata.zip(total) else {
        return 0;
    };
    let number = |key| metadata.get(key).and_then(paging::number);
    if page == 0
        || rows == 0
        || rows != unique
        || number("_page") != Some(u64::from(page))
        || number("_size") != Some(100)
        || number("_total") != Some(total)
    {
        return 0;
    }
    let expected_slots = total.saturating_sub(u64::from(page - 1) * 100).min(100) as usize;
    if number("_count") == Some(expected_slots as u64) {
        expected_slots.saturating_sub(rows)
    } else {
        0
    }
}

pub(super) async fn fetch(
    client: reqwest::Client,
    base: &str,
    pwd_id: &str,
    stoken: &str,
    root: &str,
    cookie: Option<&str>,
    cancel: CancellationToken,
    user_agent: Option<&str>,
    network: crate::cloud_request::CloudRequestContext,
    allow_visible: bool,
) -> Result<(Vec<QuarkFileItem>, usize), String> {
    let mut source = QuarkSource {
        context: Context::new(client, base, cancel, "夸克网盘")
            .with_user_agent(user_agent)
            .with_network(network),
        pwd_id,
        stoken,
        cookie,
        allow_visible,
    };
    let listing = paging::collect_listing(&mut source, root, allow_visible).await?;
    let items = listing
        .entries
        .into_iter()
        .map(|entry| {
            let text = |key| {
                entry
                    .raw
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::to_owned)
            };
            QuarkFileItem {
                id: entry.id,
                name: entry.name.clone(),
                kind: if entry.folder {
                    "drive#folder"
                } else {
                    "drive#file"
                }
                .into(),
                size: entry.size,
                path: entry.path,
                share_fid_token: text("share_fid_token").or_else(|| text("fid_token")),
                mime_type: text("mime_type"),
                file_extension: text("file_extension").or_else(|| {
                    entry
                        .name
                        .rsplit_once('.')
                        .map(|(_, extension)| extension.to_owned())
                }),
                thumbnail_url: text("thumbnail").or_else(|| text("icon")),
                format_type: text("format_type"),
            }
        })
        .collect();
    Ok((items, listing.omitted))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud_pagination::fixture::{Fixture, Scenario, Style};
    #[tokio::test]
    async fn quark_real_pagination_requests_are_complete_or_explicitly_fail() {
        for case in Scenario::ALL {
            let fixture = Fixture::start(Style::Quark, case).await;
            let mut source = QuarkSource {
                context: fixture.context(),
                pwd_id: "synthetic-share",
                stoken: "synthetic-sign",
                cookie: Some("synthetic-cookie"),
                allow_visible: false,
            };
            let result = paging::collect(&mut source, Style::Quark.root()).await;
            if matches!(case, Scenario::Truncated) {
                assert!(result.as_ref().err().is_some_and(|error| {
                    error.contains("第 1 页收到 0 条，网盘声明目录共 101 条")
                }));
            }
            fixture.verify(result);
        }
    }

    #[tokio::test]
    async fn explicit_quark_selection_reports_exactly_the_verified_omission() {
        let fixture = Fixture::start(Style::Quark, Scenario::QuarkOmittedSlots).await;
        let mut source = QuarkSource {
            context: fixture.context(),
            pwd_id: "synthetic-share",
            stoken: "synthetic-sign",
            cookie: None,
            allow_visible: false,
        };
        let strict = paging::collect(&mut source, "0").await;
        assert!(matches!(strict, Err(error) if error.contains("目录分页未返回全部条目")));
        source.allow_visible = true;
        let visible = paging::collect_listing(&mut source, "0", true)
            .await
            .unwrap();
        assert_eq!(visible.omitted, 7);
        assert_eq!(visible.entries.len(), 116);
        assert_eq!(visible.entries.last().unwrap().id, "123");
        assert!(visible.entries.iter().all(|entry| !matches!(
            entry.id.as_str(),
            "13" | "14" | "15" | "16" | "17" | "18" | "19"
        )));
    }

    #[test]
    fn reported_omissions_require_an_exact_nonempty_page_and_consistent_slots() {
        let metadata = serde_json::json!({"_page":1,"_size":100,"_count":100,"_total":123});
        assert_eq!(reported_omissions(Some(&metadata), 1, Some(123), 93, 93), 7);
        assert_eq!(reported_omissions(Some(&metadata), 1, Some(123), 0, 0), 0);
        assert_eq!(
            reported_omissions(Some(&metadata), 1, Some(123), 100, 93),
            0
        );
        assert_eq!(reported_omissions(Some(&metadata), 2, Some(123), 93, 93), 0);
        assert_eq!(reported_omissions(Some(&metadata), 1, Some(124), 93, 93), 0);
    }
}
