use super::*;

#[test]
fn only_normal_official_work_pages_may_request_a_directory() {
    let work = |s: &str| {
        let mut u = Url::parse(&super::super::normalize_bilibili_video_url(s)).unwrap();
        u.set_fragment(None);
        super::work(&u)
    };
    assert_eq!(
        work("https://www.bilibili.com/zh-Hans/video/BV177Hf6HE5Z/?utm_source=one#t=2"),
        Some(("bvid", "BV177Hf6HE5Z".into()))
    );
    assert_eq!(
        work("https://m.bilibili.com/video/av42"),
        Some(("aid", "42".into()))
    );
    for u in [
        "http://www.bilibili.com/video/av42",
        "https://www.bilibili.com:9000/video/av42",
        "https://user@www.bilibili.com/video/av42",
        "https://bilibili.com.example/video/av42",
        "https://live.bilibili.com/video/av42",
        "https://www.bilibili.com/video/av42/extra",
        "https://www.bilibili.com/video/av+42",
        "https://www.bilibili.com/video/av0",
        "https://www.bilibili.com/video/BV123",
        "https://www.bilibili.com/video/BV177Hf6HE5!",
        "https://www.bilibili.com/bangumi/play/ep334570",
    ] {
        assert_eq!(work(u), None, "{u}");
    }
}

#[test]
fn accepts_a_single_positive_official_part_and_rejects_ambiguous_input() {
    let parse = |query: &str| {
        requested_part(
            &Url::parse(&format!(
                "https://www.bilibili.com/video/BV177Hf6HE5Z?{query}"
            ))
            .unwrap(),
        )
    };
    assert_eq!(parse("spm_id_from=share&p=1"), Ok(Some(1)));
    assert_eq!(parse("p=2&spm_id_from=share"), Ok(Some(2)));
    assert_eq!(parse("spm_id_from=share"), Ok(None));
    for query in [
        "p=1&p=1",
        "p=2&p=3",
        "p=",
        "p=0",
        "p=-1",
        "p=1.1",
        "p=02",
        "p=%2B1",
        "p=222222222222222222222",
    ] {
        assert!(parse(query).is_err(), "{query}");
    }
}

fn works(episodes: Value) -> Value {
    json!({"bvid":"BV177Hf6HE5Z","cid":42,"ugc_season":{"title":"合集",
           "sections":[{"episodes":episodes}]}})
}

#[test]
fn distinct_videos_and_multipart_items_stay_in_catalog_order_without_resolving_streams() {
    let mut data = works(json!([
        {"bvid":"BV1KkHf6NEV4","title":"Nuke","pages":[{"cid":41,"page":1,"duration":70}]},
        {"bvid":"BV177Hf6HE5Z","title":"Mari","pages":[{"cid":42,"page":1,"part":"上","duration":35},{"cid":43,"page":2,"part":"下","duration":49}]},
        {"aid":44,"title":"仅嵌入 page","page":{"cid":44,"page":1},"arc":{"duration":60}},
        {"aid":45,"cid":45,"title":"旧目录条目","arc":{"videos":1}}
    ]));
    data["pages"] = json!([{"page":1,"cid":42},{"page":2,"cid":43}]);
    let catalog = directory(&data, None).unwrap().unwrap();
    assert_eq!(catalog["extractor_key"], "BiliBiliUgc");
    let rows = catalog["entries"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(
        rows[0]["url"],
        "https://www.bilibili.com/video/BV1KkHf6NEV4"
    );
    assert_eq!(rows[0]["duration"], 70);
    assert!(rows[0].get("current").is_none());
    assert_eq!(
        rows[1]["url"],
        "https://www.bilibili.com/video/BV177Hf6HE5Z?p=1"
    );
    assert_eq!(rows[1]["current"], true);
    assert_eq!(
        rows[2]["url"],
        "https://www.bilibili.com/video/BV177Hf6HE5Z?p=2"
    );
    assert!(rows[2]["title"].as_str().unwrap().contains("P2"));
    assert_eq!(rows[3]["url"], "https://www.bilibili.com/video/av44");
    assert_eq!(rows[3]["duration"], 60);
    assert_eq!(rows[4]["url"], "https://www.bilibili.com/video/av45");
    assert!(rows.iter().all(|r| r.get("formats").is_none()));
    assert_eq!(rows.iter().filter(|r| r["current"] == true).count(), 1);
    let second = directory(&data, Some(2)).unwrap().unwrap();
    let current: Vec<_> = second["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["current"] == true)
        .collect();
    assert_eq!(current.len(), 1);
    assert_eq!(
        current[0]["url"],
        "https://www.bilibili.com/video/BV177Hf6HE5Z?p=2"
    );
    assert!(directory(&data, Some(3)).is_err());
    data["pages"] = json!([{"page":2,"cid":42},{"page":2,"cid":43}]);
    assert!(directory(&data, Some(2)).is_err());
}

#[test]
fn rejects_incomplete_catalog_instead_of_guessing_a_missing_work_or_part() {
    assert!(directory(&json!({"pages":[{"cid":42}]}), Some(2))
        .unwrap()
        .is_none());
    for row in [
        json!({"bvid":"https://malicious.example","aid":123,"cid":42}),
        json!({"bvid":"BV177Hf6HE5Z", "pages":[{"cid":42,"page":0}]}),
        json!({"aid":1,"page":{"page":1}}),
        json!({"aid":1,"cid":42,"arc":{"videos":3}}),
    ] {
        assert!(directory(&works(json!([row])), None).is_err());
    }
    let mut partial = works(json!([{"aid":1,"cid":42}]));
    partial["ugc_season"]["ep_count"] = json!(8);
    assert!(directory(&partial, None).is_err());
    let unrelated = directory(&works(json!([{"bvid":"BV1KkHf6NEV4","cid":42}])), None)
        .unwrap()
        .unwrap();
    assert!(unrelated["entries"][0].get("current").is_none());
}

#[tokio::test]
#[ignore = "显式验证公开 B 站目录，默认测试不联网"]
async fn public_mari_page_lists_only_metadata_for_its_real_season() {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let val = inspect(
        &client,
        "https://www.bilibili.com/video/BV177Hf6HE5Z?p=1&spm_id_from=share",
    )
    .await
    .unwrap()
    .unwrap();
    let rows = val["entries"].as_array().unwrap();
    assert!(rows
        .iter()
        .any(|r| r["url"] == "https://www.bilibili.com/video/BV1KkHf6NEV4"));
    assert!(rows.iter().any(
        |r| r["url"] == "https://www.bilibili.com/video/BV177Hf6HE5Z" && r["current"] == true
    ));
    assert!(rows.iter().all(|r| r.get("formats").is_none()));
}
