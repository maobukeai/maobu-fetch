use super::*;

const CLIP: &str = "https://cdn4.telesco.pe/file/clip.mp4?token=available";

#[test]
fn attachment_parser_reads_same_group_members_and_honors_protection() {
    let post = PublicPost {
        username: "TelegramTips",
        id: 298,
    };
    let video = format!(
        r#"<a class="tgme_widget_message_video_player grouped_media_wrap" href="https://t.me/TelegramTips/298?single">{}</a>"#,
        video(CLIP)
    );
    let image = r#"<a class="tgme_widget_message_photo_wrap grouped_media_wrap" href="https://t.me/TelegramTips/299?single" style="background-image:url('https://cdn4.telesco.pe/file/second.jpg')"></a>"#;
    let other = r#"<a class="tgme_widget_message_photo_wrap grouped_media_wrap" href="https://t.me/Other/299?single" style="background-image:url('https://cdn4.telesco.pe/file/other.jpg')"></a>"#;
    let html = message(
        "TelegramTips/298",
        &format!(r#"<div class="tgme_widget_message_grouped_wrap">{video}{image}{other}</div>"#),
    );
    let album = attachment::discover(&html, &post).unwrap();
    assert_eq!(album.items.len(), 2);
    assert_eq!(album.listed, 2);
    assert!(!album.blocked);
    let locked = message(
        "TelegramTips/298",
        &(html_value_fixture() + r#"<div data-protected-content="1"></div>"#),
    );
    assert!(attachment::discover(&locked, &post).unwrap().blocked);
}

fn html_value_fixture() -> String {
    r#"<a class="tgme_widget_message_photo_wrap" href="https://t.me/TelegramTips/298" style="background-image:url('https://cdn4.telesco.pe/file/official.jpg')"></a>"#.into()
}

#[test]
fn file_name_only_widget_is_not_a_download() {
    let post = PublicPost {
        username: "TelegramTips",
        id: 298,
    };
    let doc = r#"<a class="tgme_widget_message_document_wrap" href="https://t.me/TelegramTips/298"><div class="tgme_widget_message_document_title">manual &amp; guide.pdf</div></a>"#;
    let found = attachment::discover(&message("TelegramTips/298", doc), &post).unwrap();
    assert_eq!(found.listed, 1);
    assert_eq!(found.document.as_deref(), Some("manual & guide.pdf"));
    assert!(found.items.is_empty());
    assert!(download_mime("audio/ogg; charset=binary"));
    assert!(download_mime("image/jpeg"));
    assert!(download_mime("application/pdf"));
    assert!(!download_mime("text/html; charset=UTF-8"));
}

fn message(name: &str, inner: &str) -> String {
    format!(
        r#"<div class="tgme_widget_message js-widget_message" data-post="{name}"><div>{inner}</div></div>"#
    )
}

fn video(url: &str) -> String {
    format!(
        r#"<video width="100%" src='{url}' class="tgme_widget_message_video js-message_video"></video>"#
    )
}

#[test]
fn public_message_paths_are_exact_and_private_and_comment_links_stay_in_telegram() {
    let view = |raw: &str| {
        let url = Url::parse(raw).unwrap();
        assert!(official(&url));
        public_post(&url).map(|post| post.permalink())
    };
    for raw in [
        "https://t.me/TelegramTips/298?t=10",
        "https://telegram.me/s/TelegramTips/298/",
        "https://telegram.dog/TelegramTips/4/298?single&thread=4",
    ] {
        assert_eq!(view(raw), Ok("https://t.me/TelegramTips/298".into()));
    }
    for raw in [
        "https://t.me/c/123456789/298",
        "https://t.me/c/123456789/3489/298?thread=3489",
        "https://t.me/TelegramTips/298?comment=313",
    ] {
        assert_eq!(view(raw), Err(ACCESS));
    }
    for raw in [
        "https://t.me/+secretInvitation",
        "https://t.me/joinchat/q1w2",
        "https://t.me/TelegramTips",
        "https://t.me/TelegramTips/0",
        "https://t.me/TelegramTips/%32%39%38",
        "https://t.me/TelegramTips/2147483648",
    ] {
        assert_eq!(view(raw), Err(INVALID));
    }
}

#[test]
fn looks_like_first_party_only_with_secure_correct_origin() {
    for valid in [
        CLIP,
        "https://cdn1.cdn-telegram.org/file/photo_1.jpg",
        "https://cdn-1.cdn-telegram.org/file/photo_1.jpg",
        "https://cdn4.telegram-cdn.org/file/clip-2.mp4?token=1",
    ] {
        assert!(media(&Url::parse(valid).unwrap()), "{valid}");
    }
    for raw in [
        "http://cdn4.telesco.pe/file/clip.mp4",
        "https://cdn4.telesco.pe.example.org/file/clip.mp4",
        "https://cdn4.cdn-telegram.org.evil.invalid/file/clip.mp4",
        "https://cdn4.telesco.pe@invalid.example/file/clip.mp4",
        "https://cdn4.telesco.pe:8443/file/clip.mp4",
        "https://cdn4.telesco.pe/proxy/clip.mp4",
        "https://cdn4.telesco.pe/file/child/clip.mp4",
    ] {
        assert!(!media(&Url::parse(raw).unwrap()), "{raw}");
    }
    assert!(!official(
        &Url::parse("https://user@t.me/TelegramTips/298").unwrap()
    ));
    assert!(!official(
        &Url::parse("https://t.me.invalid/TelegramTips/298").unwrap()
    ));
}

#[test]
fn normalizes_http_www_tg_scheme_topic_and_trailing_punctuation() {
    assert_eq!(
        normalize_official_url("http://www.t.me/s/TelegramTips/4/298?single，")
            .unwrap()
            .as_str(),
        "https://t.me/s/TelegramTips/4/298?single"
    );
    let topic = normalize_official_url("https://t.me/s/TelegramTips/4/298").unwrap();
    assert_eq!(public_post(&topic).unwrap().permalink(), "https://t.me/TelegramTips/298");
    assert_eq!(
        normalize_official_url("tg://resolve?domain=TelegramTips&post=298&single=1")
            .unwrap()
            .as_str(),
        "https://t.me/TelegramTips/298?single=1"
    );
    assert_eq!(
        normalize_official_url("tg://privatepost?channel=12345&post=99&thread=7")
            .unwrap()
            .as_str(),
        "https://t.me/c/12345/7/99?thread=7"
    );
    assert_eq!(
        normalize_official_url(
            "tg://resolve?domain=TelegramTips&post=298&single=evil%26x=1&comment=bad&t=90s"
        )
        .unwrap()
        .as_str(),
        "https://t.me/TelegramTips/298?single=&t=90s"
    );
    assert_eq!(
        normalize_official_url("t.me/TelegramTips/298")
            .unwrap()
            .as_str(),
        "https://t.me/TelegramTips/298"
    );
    assert!(normalize_official_url("http://user:pass@t.me/TelegramTips/298").is_none());
    assert!(normalize_official_url("https://t.me:8443/TelegramTips/298").is_none());
}

#[test]
fn discovers_roundvideo_source_tag_spaced_bg_image_audio_title_and_too_big() {
    let post = PublicPost {
        username: "TelegramTips",
        id: 301,
    };
    let round = r#"<a class="tgme_widget_message_roundvideo_player" href="https://t.me/TelegramTips/301"><video class="tgme_widget_message_roundvideo"><source src="https://cdn4.cdn-telegram.org/file/round.mp4" type="video/mp4"></video></a>"#;
    let photo = r#"<a class="tgme_widget_message_photo_wrap" href="https://t.me/TelegramTips/301" style="background-image: url('https://cdn1.cdn-telegram.org/file/spaced.jpg')"></a>"#;
    let audio = r#"<div class="tgme_widget_message_document_title">Voice Note</div><audio class="tgme_widget_message_voice" src="https://cdn5.telesco.pe/file/voice.ogg"></audio>"#;
    let caption = r#"<div class="tgme_widget_message_text">这是一条测试消息<br>带换行 &amp; 符号</div>"#;
    let html = message("TelegramTips/301", &format!("{round}{photo}{audio}{caption}"));
    let found = attachment::discover(&html, &post).unwrap();
    assert_eq!(found.items.len(), 3);
    assert_eq!(found.items[2].name.as_deref(), Some("Voice Note"));
    assert_eq!(found.snippet.as_deref(), Some("这是一条测试消息 带换行 & 符号"));

    let big = message(
        "TelegramTips/301",
        r#"<a class="tgme_widget_message_video_player" href="https://t.me/TelegramTips/301"><div class="message_media_not_supported_label">Media is too big</div></a>"#,
    );
    let big_found = attachment::discover(&big, &post).unwrap();
    assert!(big_found.too_big);
    assert!(big_found.items.is_empty());
    assert!(download_mime("video/webm"));
    assert!(download_mime("video/x-matroska"));
    assert!(download_mime("application/epub+zip"));
}

#[test]
fn reads_only_the_requested_complete_widget_with_an_official_original() {
    let post = PublicPost {
        username: "TelegramTips",
        id: 298,
    };
    let other = message(
        "TelegramTips/297",
        &video("https://cdn2.telesco.pe/file/other.mp4"),
    );
    let clip = video(&format!("{CLIP}&amp;v=1"));
    let fake_script = format!(
        r#"<script>const raw = '{}';</script>"#,
        message("TelegramTips/298", &clip)
    );
    let html = format!(
        "{fake_script}{other}{}{other}",
        message("telegramtips/298", &clip)
    );
    let widget::Video::Original(url) = widget::video(&html, &post) else {
        panic!("missing exact original");
    };
    assert_eq!(url.as_str(), format!("{CLIP}&v=1"));
    assert!(matches!(
        widget::video(&other, &post),
        widget::Video::Unavailable
    ));
    assert!(matches!(
        widget::video(&message("TelegramTips/298", "Media is too big"), &post),
        widget::Video::NoVideo
    ));
    assert!(matches!(
        widget::video(
            &message("TelegramTips/298", &video("https://evil.invalid/file.mp4")),
            &post
        ),
        widget::Video::NoVideo
    ));
    let restricted = message(
        "TelegramTips/298",
        &format!("{clip}<div data-noforwards='1'></div>"),
    );
    assert!(matches!(
        widget::video(&restricted, &post),
        widget::Video::Protected
    ));
}

#[tokio::test]
#[ignore = "requires access to Telegram's public post widget and CDN"]
async fn telegram_first_party_widget_exposes_the_selected_original() {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let info = inspect(&client, "https://t.me/TelegramTips/298")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(info["extractor"], "TelegramPublic");
    assert_eq!(info["formats"][0]["format_id"], "telegram-original");
    assert_eq!(info["formats"][0]["filesize"], 1_512_423);
    assert!(info["formats"][0].get("height").is_none());
}
