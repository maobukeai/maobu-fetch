use super::*;

#[test]
fn accepts_the_exact_sample_or_private_message_and_drops_unrelated_parameters() {
    assert_eq!(
        message_link("https://t.me/xianni2/550").unwrap().as_str(),
        "https://t.me/xianni2/550"
    );
    assert_eq!(
        message_link("http://www.t.me/s/xianni2/12/550?single=1，")
            .unwrap()
            .as_str(),
        "https://t.me/xianni2/12/550?single=1"
    );
    assert_eq!(
        message_link("tg://privatepost?channel=12345&post=99&thread=4")
            .unwrap()
            .as_str(),
        "https://t.me/c/12345/4/99?thread=4"
    );
    assert_eq!(
        message_link(
            "https://telegram.me/c/12345/2/3?single&thread=2&redirect=https://another.invalid/#secret"
        )
        .unwrap()
        .as_str(),
        "https://t.me/c/12345/2/3?single=&thread=2"
    );
    for invalid in [
        "https://t.me/+secret-invite",
        "https://t.me/c/123/0",
        "https://evil.example/xianni2/550",
        "https://t.me/xianni2",
        "https://t.me/login/3",
        "https://secret@t.me/xianni2/550",
    ] {
        assert!(message_link(invalid).is_err(), "{invalid}");
    }
    assert_eq!(
        target_link("https://t.me/dazhuzaiTRJ").unwrap().as_str(),
        "https://t.me/dazhuzaiTRJ"
    );
    assert_eq!(
        target_link("https://t.me/s/dazhuzaiTRJ").unwrap().as_str(),
        "https://t.me/dazhuzaiTRJ"
    );
    assert_eq!(
        target_link("https://t.me/c/123456").unwrap().as_str(),
        "https://t.me/c/123456"
    );
    assert!(target_link("https://t.me/+secret-invite").is_err());
    assert!(target_link("https://t.me/login").is_err());
}

#[test]
fn completion_requires_one_real_regular_staged_file() {
    let directory = tempfile::tempdir().unwrap();
    let stage = directory.path().join("one.part");
    let unrelated = directory.path().join("other.part");
    std::fs::write(&stage, b"exact attachment bytes").unwrap();
    std::fs::write(&unrelated, b"different bytes").unwrap();
    assert_eq!(window::completed_size(&stage, &stage), Some(22));
    assert_eq!(window::completed_size(&stage, &unrelated), None);
}
