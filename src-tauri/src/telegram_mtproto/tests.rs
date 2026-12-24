use super::{
    attachment_identity::{fixture_item, AttachmentIdentity},
    batch::{
        parse_chat_target, parse_date_bounds, parse_media_filter, ChatTarget, MediaFilterKind,
    },
    download::{
        checkpoint::{plan_chunks, remaining_chunks, ResumeState},
        effective_workers, CHUNK_SIZE,
    },
    inspect::{
        check_peer_noforwards, check_raw_message_noforwards, parse_target_link, same_attachment,
        ResolvedItem, TargetLink, PROTECTED_ERROR,
    },
    mtproto_socks_proxy,
    session_store::{self, EncryptedSession},
};
use crate::models::AppSettings;
use grammers_client::peer::Peer;
use grammers_tl_types as tl;
use tempfile::tempdir;

#[test]
fn reference_refresh_only_accepts_the_original_attachment() {
    let document = |id, bytes, file_reference| ResolvedItem {
        id: 0,
        message_id: 91,
        message_url: "https://t.me/TelegramTips/91".into(),
        peer_ref: None,
        kind: "document",
        filename: "report.pdf".into(),
        mime: "application/pdf".into(),
        bytes,
        dc_id: Some(2),
        location: tl::types::InputDocumentFileLocation {
            id,
            access_hash: 0,
            file_reference,
            thumb_size: String::new(),
        }
        .into(),
        embedded_bytes: None,
        date: None,
    };
    let original = document(1, 1_204_100, vec![1]);
    assert!(same_attachment(&original, &document(1, 1_204_100, vec![2])));
    assert!(!same_attachment(
        &original,
        &document(2, 1_204_100, vec![2])
    ));
    assert!(!same_attachment(
        &original,
        &document(1, 1_204_110, vec![2])
    ));
}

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
fn parses_chat_targets_and_rejects_invites_for_batch_scan() {
    assert_eq!(
        parse_chat_target("@TelegramTips").unwrap(),
        (
            ChatTarget::Public {
                username: "TelegramTips".into()
            },
            "https://t.me/TelegramTips".into()
        )
    );
    assert_eq!(
        parse_chat_target("https://t.me/s/tdlibchat/28688").unwrap(),
        (
            ChatTarget::Public {
                username: "tdlibchat".into()
            },
            "https://t.me/tdlibchat".into()
        )
    );
    assert_eq!(
        parse_chat_target("https://t.me/c/123456789").unwrap(),
        (
            ChatTarget::PrivateChannel {
                channel_id: 123456789
            },
            "https://t.me/c/123456789".into()
        )
    );
    assert_eq!(
        parse_chat_target("https://t.me/c/123456789/7/42").unwrap(),
        (
            ChatTarget::PrivateChannel {
                channel_id: 123456789
            },
            "https://t.me/c/123456789".into()
        )
    );
    assert_eq!(
        parse_chat_target("tg://chat/987654").unwrap(),
        (
            ChatTarget::BasicChat { chat_id: 987654 },
            "tg://chat/987654".into()
        )
    );
    assert!(parse_chat_target("https://t.me/+secretInvite").is_err());
    assert!(parse_chat_target("https://t.me/joinchat/abcdef").is_err());
    assert!(parse_chat_target("https://example.com/chat").is_err());
}

#[test]
fn validates_batch_date_bounds_and_media_filters() {
    // 2026-06-01 00:00:00 UTC+8 == 2026-05-31 16:00:00 UTC
    let (min_ts, max_ts) = parse_date_bounds(Some("2026-06-01"), Some("2026-06-01"), 480).unwrap();
    assert_eq!(min_ts, Some(1780243200));
    assert_eq!(max_ts, Some(1780243200 + 86399));
    assert!(parse_date_bounds(Some("2026-06-05"), Some("2026-06-01"), 0).is_err());
    assert!(parse_date_bounds(Some("2026-99-01"), None, 0).is_err());
    assert!(parse_date_bounds(None, None, 9999).is_err());

    assert_eq!(parse_media_filter(None).unwrap(), MediaFilterKind::All);
    assert_eq!(
        parse_media_filter(Some("video")).unwrap(),
        MediaFilterKind::Video
    );
    assert_eq!(
        parse_media_filter(Some("image")).unwrap(),
        MediaFilterKind::Image
    );
    assert_eq!(
        parse_media_filter(Some("audio")).unwrap(),
        MediaFilterKind::Audio
    );
    assert_eq!(
        parse_media_filter(Some("document")).unwrap(),
        MediaFilterKind::Document
    );
    assert!(parse_media_filter(Some("exe")).is_err());
    assert!(MediaFilterKind::Video.matches("video"));
    assert!(!MediaFilterKind::Video.matches("image"));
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

    let identity = AttachmentIdentity::extract(&fixture_item(total)).unwrap();
    let mut state = ResumeState::new(uuid::Uuid::new_v4(), identity);
    state.record_chunk(0, &[1]);
    state.record_chunk(2, &[2]);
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
    assert!(session_store::load_api_config(dir.path())
        .unwrap()
        .is_none());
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

#[test]
fn adaptive_flood_gate_recovers_parallel_requests_gradually() {
    use super::pool::{AdaptiveFloodGate, FLOOD_RECOVERY_CHUNKS};

    let gate = AdaptiveFloodGate::new(8);
    assert_eq!(gate.allowed_workers(), 8);
    gate.record_flood_wait(2);
    assert_eq!(gate.allowed_workers(), 4);
    gate.record_flood_wait(2);
    assert_eq!(gate.allowed_workers(), 2);
    gate.record_flood_wait(2);
    assert_eq!(gate.allowed_workers(), 1);
    gate.record_flood_wait(2);
    assert_eq!(gate.allowed_workers(), 1);

    for _ in 0..FLOOD_RECOVERY_CHUNKS {
        gate.record_clean_chunk();
    }
    assert_eq!(gate.allowed_workers(), 2);
    for _ in 0..(FLOOD_RECOVERY_CHUNKS * 10) {
        gate.record_clean_chunk();
    }
    assert_eq!(gate.allowed_workers(), 8);
}

#[test]
fn tdata_prefix_crypto_and_session_import_round_trip() {
    use super::tdata::{
        aes_256_ige_decrypt, create_local_key, file_key_prefix, read_tdata_session,
        test_helpers::{aes_256_ige_encrypt, build_tdf, encrypt_local, qt_write_bytes},
        verify_tdf_file,
    };

    // Official Telegram Desktop MD5("data") nibble-swapped prefix invariant:
    assert_eq!(file_key_prefix("data"), "D877F783D5D3EF8C");

    // AES-256-IGE round-trip across multiple 16-byte blocks:
    let aes_key = [0x42u8; 32];
    let aes_iv = [0x19u8; 32];
    let plain = b"0123456789abcdefFEDCBA9876543210hello_maobu_ige!";
    let cipher = aes_256_ige_encrypt(plain, &aes_key, &aes_iv);
    assert_ne!(cipher.as_slice(), plain.as_slice());
    let decrypted = aes_256_ige_decrypt(&cipher, &aes_key, &aes_iv).unwrap();
    assert_eq!(decrypted.as_slice(), plain.as_slice());

    // Build a complete synthetic tdata directory protected with a local passcode:
    let dir = tempdir().unwrap();
    let salt = [0x7Au8; 32];
    let local_key = [0x33u8; 256];
    let auth_key_dc5 = [0xABu8; 256];
    let auth_key_dc2 = [0xCDu8; 256];
    let passcode = "maobu-local-pass";

    let passcode_key = create_local_key(passcode.as_bytes(), &salt);
    let key_encrypted = encrypt_local(&local_key, &passcode_key);
    let mut info_plain = Vec::new();
    info_plain.extend_from_slice(&1i32.to_be_bytes());
    info_plain.extend_from_slice(&0i32.to_be_bytes());
    let info_encrypted = encrypt_local(&info_plain, &local_key);

    let mut key_datas_payload = Vec::new();
    qt_write_bytes(&mut key_datas_payload, &salt);
    qt_write_bytes(&mut key_datas_payload, &key_encrypted);
    qt_write_bytes(&mut key_datas_payload, &info_encrypted);
    let key_datas_tdf = build_tdf(&key_datas_payload);
    assert!(verify_tdf_file(&key_datas_tdf).is_ok());
    std::fs::write(dir.path().join("key_datas"), &key_datas_tdf).unwrap();

    // Tampered TDF checksum must fail verification:
    let mut tampered = key_datas_tdf.clone();
    tampered[10] ^= 0xFF;
    assert!(verify_tdf_file(&tampered).is_err());

    // Build modern 64-bit dbiMtpAuthorization (block_id = 75) for D877F783D5D3EF8Cs:
    let mut mtp_serialized = Vec::new();
    mtp_serialized.extend_from_slice(&(-1i32).to_be_bytes());
    mtp_serialized.extend_from_slice(&(-1i32).to_be_bytes());
    mtp_serialized.extend_from_slice(&9876543210u64.to_be_bytes());
    mtp_serialized.extend_from_slice(&5i32.to_be_bytes()); // main_dc = 5
    mtp_serialized.extend_from_slice(&2i32.to_be_bytes()); // keys_count = 2
    mtp_serialized.extend_from_slice(&5i32.to_be_bytes());
    mtp_serialized.extend_from_slice(&auth_key_dc5);
    mtp_serialized.extend_from_slice(&2i32.to_be_bytes());
    mtp_serialized.extend_from_slice(&auth_key_dc2);

    let mut account_plain = Vec::new();
    account_plain.extend_from_slice(&75u32.to_be_bytes());
    qt_write_bytes(&mut account_plain, &mtp_serialized);
    let account_encrypted = encrypt_local(&account_plain, &local_key);
    let mut account_payload = Vec::new();
    qt_write_bytes(&mut account_payload, &account_encrypted);
    std::fs::write(
        dir.path().join("D877F783D5D3EF8Cs"),
        build_tdf(&account_payload),
    )
    .unwrap();

    // Wrong / empty passcode must fail cleanly:
    assert!(read_tdata_session(dir.path().to_str(), "").is_err());
    assert!(read_tdata_session(dir.path().to_str(), "wrong").is_err());

    // Correct passcode yields exact home_dc and both DC keys:
    let imported = read_tdata_session(dir.path().to_str(), passcode).unwrap();
    assert_eq!(imported.home_dc, 5);
    assert_eq!(imported.dc_keys.len(), 2);
    assert_eq!(imported.dc_keys[0], (5, auth_key_dc5));
    assert_eq!(imported.dc_keys[1], (2, auth_key_dc2));

    // Importing into EncryptedSession persists encrypted snapshot and exposes has_auth_key:
    let app_data = tempdir().unwrap();
    let session = EncryptedSession::load_or_create(app_data.path()).unwrap();
    assert!(!session.has_auth_key());
    session
        .import_dc_keys(imported.home_dc, &imported.dc_keys)
        .unwrap();
    assert!(session.has_auth_key());
    let reloaded = EncryptedSession::load_or_create(app_data.path()).unwrap();
    assert!(reloaded.has_auth_key());
    assert_eq!(
        grammers_session::Session::home_dc_id(&*reloaded).unwrap(),
        5
    );
}

fn dummy_client() -> grammers_client::Client {
    let session = std::sync::Arc::new(grammers_session::storages::MemorySession::default());
    let pool = grammers_mtsender::SenderPool::new(session, 1);
    grammers_client::Client::new(pool.handle)
}
