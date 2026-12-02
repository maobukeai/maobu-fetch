use super::{media, post::drm, prefix, DRM};
use crate::media_platforms::public_post_http::image_extension;
use reqwest::Client;
use serde_json::{json, Value};
use url::Url;

pub(super) struct Photo {
    width: Option<u64>,
    height: Option<u64>,
    urls: Vec<Url>,
}

pub(super) fn parse(gallery: &Value) -> Result<Option<Vec<Photo>>, String> {
    if drm(gallery) {
        return Err(DRM.to_owned());
    }
    let Some(images) = gallery["images"].as_array() else {
        return Ok(None);
    };
    if images.is_empty() || images.len() > 64 {
        return Ok(None);
    }
    let mut photos = Vec::with_capacity(images.len());
    for image in images {
        let address = &image["imageURL"];
        if drm(image) || drm(address) {
            return Err(DRM.to_owned());
        }
        let Some(candidates) = address["urlList"].as_array() else {
            return Ok(None);
        };
        let urls: Vec<_> = candidates
            .iter()
            .take(12)
            .filter_map(|v| Url::parse(v.as_str()?).ok())
            .filter(media)
            .collect();
        if urls.is_empty() {
            return Ok(None);
        }
        let dimension = |k: &str| image[k].as_u64().filter(|n| (1..=32768).contains(n));
        photos.push(Photo {
            width: dimension("imageWidth"),
            height: dimension("imageHeight"),
            urls,
        });
    }
    Ok(Some(photos))
}

pub(super) async fn format(client: &Client, photo: Photo, index: usize) -> Option<Value> {
    for candidate in photo.urls {
        let Some((url, bytes, total)) = prefix(client, candidate, None).await else {
            continue;
        };
        let Some(ext) = image_extension(&bytes) else {
            continue;
        };
        return Some(
            json!({"format_id":format!("tiktok-image-{index}"),"format_note":format!("图片 {index}"),
            "url":url.as_str(),"image_url":url.as_str(),"ext":ext,"protocol":"https","vcodec":"none","acodec":"none",
            "width":photo.width,"height":photo.height,"filesize":total}),
        );
    }
    None
}
