use super::{
    download::{effective_workers, plan_chunks, remaining_chunks, ResumeState, CHUNK_SIZE},
    inspect::{check_peer_noforwards, check_raw_message_noforwards, parse_target_link, TargetLink, PROTECTED_ERROR},
    mtproto_socks_proxy,
    session_store::{self, EncryptedSession},
};
use crate::models::AppSettings;
use grammers_client::peer::Peer;
use grammers_tl_types as tl;
use tempfile::tempdir;

#[test]
fn parses_public_private_topic_and_tg_scheme_links() {
    let (pub_link, _) = parse_target_link("https://t.me/TelegramTips/298").unwrap();
    assert_eq!(
        pub_link,
        TargetLink::Public {
            username: "TelegramTips".into(),
            message_id: 298
        }
    );
    let (bare, _) = parse_target_link("t.me/s/TelegramTips/4/298").unwrap();
    assert_eq!(
        bare,
        TargetLink::Public {
            username: "TelegramTips".into(),
            message_id: 298
        }
    );
    let (priv_link, _) = parse_target_link("https://t.me/c/123456789/7/42").unwrap();
    assert_eq!(
        priv_link,
        TargetLink::PrivateChannel {
            channel_id: 123456789,
            message_id: 42
        }
    );
    let (tg_priv, _) = parse_target_link("tg://privatepost?channel=987654&post=55").unwrap();
    assert_eq!(
        tg_priv,
        TargetLink::PrivateChannel {
            channel_id: 987654,
            message_id: 55
        }
    );
    assert!(parse_target_link("https://t.me/TelegramTips").is_err());
    assert!(parse_target_link("https://example.com/a/1").is_err());
}

#[test]
fn enforces_three_way_noforwards_content_protection() {
    let channel = tl::types::Channel {
        creator: false,
        left: false,
        broadcast: true,
        verified: false,
        megagroup: false,
        restricted: false,
        signatures: false,
        min: false,
        scam: false,
        has_link: false,
        has_geo: false,
        slowmode_enabled: false,
        call_active: false,
        call_not_empty: false,
        fake: false,
        gigagroup: false,
        noforwards: true,
        join_to_send: false,
        join_request: false,
        forum: false,
        stories_hidden: false,
        stories_hidden_min: false,
        stories_unavailable: false,
        signature_profiles: false,
        autotranslation: false,
        broadcast_messages_allowed: false,
        monoforum: false,
        forum_tabs: false,
        in_news: false,
        forum_sidebar: false,
        id: 1001,
        access_hash: Some(42),
        title: "Protected Channel".into(),
        username: None,
        photo: tl::enums::ChatPhoto::Empty,
        date: 0,
        restriction_reason: None,
        admin_rights: None,
        banned_rights: None,
        default_banned_rights: None,
        participants_count: None,
        usernames: None,
        stories_max_id: None,
        color: None,
        profile_color: None,
        emoji_status: None,
        level: None,
        subscription_until_date: None,
        bot_verification_icon: None,
        send_paid_messages_stars: None,
        linked_monoforum_id: None,
        linked_community_id: None,
        pinned_msg_id: None,
    };
    let client = dummy_client();
    let protected_channel = Peer::from_raw(&client, tl::enums::Chat::Channel(channel));
    assert_eq!(
        check_peer_noforwards(&protected_channel).unwrap_err(),
        PROTECTED_ERROR
    );

    let chat = tl::types::Chat {
        creator: false,
        left: false,
        deactivated: false,
        call_active: false,
        call_not_empty: false,
        noforwards: true,
        id: 2002,
        title: "Protected Group".into(),
        photo: tl::enums::ChatPhoto::Empty,
        participants_count: 2,
        date: 0,
        version: 1,
        migrated_to: None,
        admin_rights: None,
        default_banned_rights: None,
    };
    let protected_group = Peer::from_raw(&client, tl::enums::Chat::Chat(chat));
    assert_eq!(
        check_peer_noforwards(&protected_group).unwrap_err(),
        PROTECTED_ERROR
    );

    let msg = tl::enums::Message::Message(tl::types::Message {
        out: false,
        mentioned: false,
        media_unread: false,
        silent: false,
        post: false,
        from_scheduled: false,
        legacy: false,
        edit_hide: false,
        pinned: false,
        noforwards: true,
        video_processing_pending: false,
        paid_suggested_post_stars: false,
        invert_media: false,
        id: 10,
        from_id: None,
        from_boosts_applied: None,
        from_rank: None,
        peer_id: tl::enums::Peer::Channel(tl::types::PeerChannel { channel_id: 1001 }),
        saved_peer_id: None,
        fwd_from: None,
        via_bot_id: None,
        reply_to: None,
        date: 0,
        message: String::new(),
        media: None,
        reply_markup: None,
        entities: None,
        views: None,
        forwards: None,
        replies: None,
        edit_date: None,
        post_author: None,
        grouped_id: None,
        restriction_reason: None,
        ttl_period: None,
        reactions: None,
        quick_reply_shortcut_id: None,
        via_business_bot_id: None,
        guestchat_via_from: None,
        offline: false,
        effect: None,
        factcheck: None,
        report_delivery_until_date: None,
        paid_message_stars: None,
        paid_suggested_post_ton: false,
        suggested_post: None,
        schedule_repeat_period: None,
        summary_from_language: None,
        rich_message: None,
    });
    assert_eq!(
        check_raw_message_noforwards(&msg).unwrap_err(),
        PROTECTED_ERROR
    );
}

#[test]
fn plans_parallel_chunks_and_skips_completed_on_resume() {
    let total = CHUNK_SIZE * 3 + 12345;
    let plan = plan_chunks(total, CHUNK_SIZE);
    assert_eq!(plan.len(), 4);
    assert_eq!(plan[0].offset, 0);
    assert_eq!(plan[0].expected_len, CHUNK_SIZE);
    assert_eq!(plan[3].offset, CHUNK_SIZE * 3);
    assert_eq!(plan[3].expected_len, 12345);
    assert_eq!(plan.iter().map(|c| c.expected_len).sum::<u64>(), total);

    let mut state = ResumeState {
        total_bytes: total,
        chunk_size: CHUNK_SIZE,
        completed_chunks: Default::default(),
    };
    state.completed_chunks.insert(0);
    state.completed_chunks.insert(2);
    let left = remaining_chunks(&plan, &state);
    assert_eq!(left.len(), 2);
    assert_eq!(left[0].index, 1);
    assert_eq!(left[1].index, 3);
    assert_eq!(effective_workers(32, plan.len()), 4);
    assert_eq!(effective_workers(0, plan.len()), 1);
}

#[test]
fn encrypted_config_and_session_never_store_plaintext_and_wipe_cleanly() {
    let dir = tempdir().unwrap();
    let secret_hash = "0123456789abcdef0123456789abcdef";
    let cfg = session_store::validate_api_config(123456, secret_hash).unwrap();
    session_store::save_api_config(dir.path(), &cfg).unwrap();

    let raw_on_disk = std::fs::read_to_string(dir.path().join("tg-mtproto/config.enc")).unwrap();
    assert!(
        !raw_on_disk.contains(secret_hash),
        "api_hash must never be stored in plaintext on disk"
    );
    let loaded = session_store::load_api_config(dir.path()).unwrap().unwrap();
    assert_eq!(loaded.api_id, 123456);
    assert_eq!(loaded.api_hash, secret_hash);

    let session = EncryptedSession::load_or_create(dir.path()).unwrap();
    session.save().unwrap();
    assert!(session_store::has_saved_session(dir.path()));
    session_store::wipe_all(dir.path()).unwrap();
    assert!(!session_store::has_saved_session(dir.path()));
    assert!(session_store::load_api_config(dir.path()).unwrap().is_none());
}

#[test]
fn socks5_proxy_normalization_only_accepts_socks_and_preserves_auth() {
    let mut s = AppSettings::default();
    s.proxy_mode = "manual".into();
    s.proxy_url = "socks5h://127.0.0.1:7891".into();
    s.proxy_username = "alice".into();
    s.proxy_password = "pw".into();
    assert_eq!(
        mtproto_socks_proxy(&s).as_deref(),
        Some("socks5://alice:pw@127.0.0.1:7891")
    );
    s.proxy_url = "http://127.0.0.1:7890".into();
    assert_eq!(mtproto_socks_proxy(&s), None);
}

fn dummy_client() -> grammers_client::Client {
    let session = std::sync::Arc::new(grammers_session::storages::MemorySession::default());
    let pool = grammers_mtsender::SenderPool::new(session, 1);
    grammers_client::Client::new(pool.handle)
}
