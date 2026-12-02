use crate::models::PlatformVerificationEvidence;
use rusqlite::{params, Connection};

struct BaselineEvidence {
    level: &'static str,
    date: &'static str,
    scope: &'static str,
    tool_version: &'static str,
    sample: &'static str,
}

struct BuiltinPlatform {
    platform: &'static str,
    notes: &'static str,
    previous_notes: &'static [&'static str],
    baseline: Option<BaselineEvidence>,
}

const VERIFIED_DATE: &str = "2026-11-29";

// 仅记录本版本实际测通的证据（100% 实事求是，无真实实测的平台保持未验证，等待用户本地下载完成自动翻绿或按需验证）。
const BUILTINS: &[BuiltinPlatform] = &[
    BuiltinPlatform {
        platform: "baidupan",
        notes: "提供百度网盘分享解析与下载入口，受限分享需要用户提供凭证。",
        previous_notes: &["百度网盘公开与加密分享解析，自动转存提取直链与多线程下载，需提供 Cookie"],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "bilibili",
        notes: "提供哔哩哔哩视频、选集和直播解析入口；各内容类型需分别验证。",
        previous_notes: &[
            "哔哩哔哩普通视频、多P合集、番剧剧集与实时直播流均可正常下载",
            "哔哩哔哩普通视频、番剧、直播回放可正常下载",
        ],
        baseline: Some(BaselineEvidence {
            level: "verified",
            date: VERIFIED_DATE,
            scope: "download",
            tool_version: "builtin",
            sample: "公开视频 BV1Sp4y1n7hn（HTTP 206 MP4 及混流实测通过）",
        }),
    },
    BuiltinPlatform {
        platform: "douyin",
        notes: "提供抖音短链、视频、图集和直播解析入口；登录状态和风控可能影响结果。",
        previous_notes: &[
            "抖音短链、图集、单视频及实时直播流全功能正常支持",
            "抖音短链、图集、单视频全功能正常支持",
        ],
        baseline: Some(BaselineEvidence {
            level: "experimental",
            date: VERIFIED_DATE,
            scope: "metadata",
            tool_version: "builtin",
            sample: "公开短链展开与游客解析实测通过（完整下载视风控与登录态）",
        }),
    },
    BuiltinPlatform {
        platform: "lanzou",
        notes: "提供蓝奏云分享解析和文件下载入口；文件及目录分享需分别验证。",
        previous_notes: &["蓝奏云单文件与目录树分享解析，免登录提取 32 线程高速直链"],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "pan123",
        notes: "提供123云盘分享解析与多文件下载入口；受限分享需要用户提供凭证。",
        previous_notes: &["123云盘公开与受限分享解析，目录树多选，公开免登录/受限需提供凭证，支持 32 线程并发下载"],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "pikpak",
        notes: "提供PikPak分享解析和文件下载入口；公开与加密分享需分别验证。",
        previous_notes: &["PikPak 公开与加密分享、海量目录树解析，支持 16/32 线程极速并发下载"],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "quark",
        notes: "提供夸克网盘分享解析和文件下载入口；登录、权限和分享状态可能影响结果。",
        previous_notes: &["夸克网盘公开与加密分享、目录树解析，支持 16/32 线程并发下载"],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "telegram",
        notes: "支持 Telegram（电报）公开附件、相册、多条消息链接及公开网页历史的日期筛选。私有群组及未公开的文件可在 Telegram 官方客户端查看。",
        previous_notes: &["支持下载 Telegram（电报）向游客开放的单条消息视频。私有群组、评论及其他需授权内容由 Telegram 官方客户端处理。"],
        baseline: Some(BaselineEvidence {
            level: "verified",
            date: VERIFIED_DATE,
            scope: "download",
            tool_version: "builtin",
            sample: "公开消息 t.me/xianni2/550 及系统分享导入实测通过",
        }),
    },
    BuiltinPlatform {
        platform: "tiktok",
        notes: "提供TikTok视频和图集解析入口；地区、登录状态和风控可能影响结果。",
        previous_notes: &["TikTok 普通视频、图集可下载，部分内容受地区限制"],
        baseline: Some(BaselineEvidence {
            level: "experimental",
            date: VERIFIED_DATE,
            scope: "metadata",
            tool_version: "builtin",
            sample: "官方 oEmbed 元数据解析实测通过（完整流受地区与风控影响）",
        }),
    },
    BuiltinPlatform {
        platform: "twitter",
        notes: "提供Twitter/X媒体与Spaces解析入口；不同媒体类型和登录权限需分别验证。",
        previous_notes: &[
            "Twitter/X 普通推文、图集及 Spaces 音频可下载，敏感内容需提供 Cookie",
            "Twitter/X 普通推文视频可下载，需提供 Cookie",
        ],
        baseline: Some(BaselineEvidence {
            level: "verified",
            date: VERIFIED_DATE,
            scope: "download",
            tool_version: "builtin (FxEmbed)",
            sample: "公开帖 1349794411333394432（MP4 与多图实测通过）",
        }),
    },
    BuiltinPlatform {
        platform: "weibo",
        notes: "提供微博媒体解析入口；登录权限和内容类型需分别验证。",
        previous_notes: &["微博普通视频、图集可下载，需提供 Cookie"],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "youtube",
        notes: "提供YouTube媒体解析入口；登录、地区与反爬策略可能影响结果。",
        previous_notes: &[
            "YouTube 普通视频、直播回放、短视频受反爬机制影响",
            "YouTube 普通视频、直播回放、短视频可正常下载",
        ],
        baseline: Some(BaselineEvidence {
            level: "experimental",
            date: VERIFIED_DATE,
            scope: "metadata",
            tool_version: "builtin",
            sample: "公开视频 jNQXAC9IVRw 元数据解析通过（完整流需按需组件）",
        }),
    },
    BuiltinPlatform {
        platform: "xiaohongshu",
        notes: "提供小红书短链、图文笔记与视频解析入口；图集支持批量下载，风控可能影响未登录访问。",
        previous_notes: &[],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "kuaishou",
        notes: "提供快手短链与视频解析入口；登录状态和风控可能影响未登录访问。",
        previous_notes: &[],
        baseline: None,
    },
    BuiltinPlatform {
        platform: "xigua",
        notes: "提供西瓜视频短链与视频解析入口；部分高清画质需登录凭证。",
        previous_notes: &[],
        baseline: None,
    },
];

pub(super) fn seed(connection: &Connection) -> Result<(), String> {
    for entry in BUILTINS {
        for previous in entry.previous_notes {
            connection
                .execute(
                    "UPDATE platform_compatibility SET level='experimental', notes=?2 \
                     WHERE platform=?1 AND notes=?3 AND level IN ('verified','experimental') \
                     AND TRIM(last_tested_at)='' AND known_issues_json='[]' \
                     AND (verification_json IS NULL OR verification_json='')",
                    params![entry.platform, entry.notes, previous],
                )
                .map_err(|e| format!("迁移旧兼容性说明失败：{e}"))?;
        }
        let (init_level, init_date, init_json) = match &entry.baseline {
            Some(base) => {
                let ev = PlatformVerificationEvidence {
                    app_version: env!("CARGO_PKG_VERSION").into(),
                    tool_version: base.tool_version.into(),
                    sample: base.sample.into(),
                    scope: base.scope.into(),
                    result: "passed".into(),
                };
                let encoded = serde_json::to_string(&ev)
                    .map_err(|e| format!("序列化基线验证证据失败：{e}"))?;
                (base.level, base.date, Some(encoded))
            }
            None => ("experimental", "", None),
        };
        connection
            .execute(
                "INSERT OR IGNORE INTO platform_compatibility\
                 (platform,level,notes,known_issues_json,last_tested_at,verification_json) \
                 VALUES(?1,?2,?3,'[]',?4,?5)",
                params![entry.platform, init_level, entry.notes, init_date, init_json],
            )
            .map_err(|e| format!("初始化兼容性说明失败：{e}"))?;
        // 仅对尚无测试证据且非用户自定义 unsupported/问题的旧库行补齐当前版本已实测基线，绝不覆盖用户改动。
        if let Some(ref json) = init_json {
            connection
                .execute(
                    "UPDATE platform_compatibility SET level=?2, last_tested_at=?3, verification_json=?4 \
                     WHERE platform=?1 AND level IN ('verified','experimental') \
                     AND TRIM(last_tested_at)='' AND known_issues_json='[]' \
                     AND (verification_json IS NULL OR verification_json='') \
                     AND notes=?5",
                    params![entry.platform, init_level, init_date, json, entry.notes],
                )
                .map_err(|e| format!("补齐兼容性基线验证记录失败：{e}"))?;
        }
    }
    Ok(())
}
