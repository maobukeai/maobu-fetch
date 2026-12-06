"""Resolve user-selected, unprotected web media. All transfers stay in the Rust queue."""
import json
import re
import sys
from urllib.parse import urlsplit
from maobu_media_session import authorization_failure, reported_drm, seed_extractor, seeds_from_snapshot


class ProbeDiagnostics:
    def __init__(self):
        self.access = False
        self.drm = False

    def debug(self, *_): pass
    def error(self, *_): pass

    def warning(self, detail):
        # yt-dlp may warn instead of raising when unplayable formats can be skipped.
        self.access |= authorization_failure(detail)
        self.drm |= reported_drm(detail)


def http_url(value):
    if not isinstance(value, str) or len(value) > 14000:
        return None
    try:
        address = urlsplit(value)
    except ValueError:
        return None
    if address.scheme not in ("http", "https") or not address.hostname or address.username or address.password:
        return None
    return value


def codec_name(value):
    value = str(value or "").lower()
    for prefixes, name in ((("avc","h264"),"H.264"), (("hev","hvc","hevc"),"H.265"),
                           (("av01","av1"),"AV1"), (("vp09","vp9"),"VP9")):
        if value.startswith(prefixes): return name
    return value.split(".")[0][:16]


def formats(entry, wanted_playlist):
    if entry.get("has_drm"):
        return []
    result = []
    seen = set()
    title = str(entry.get("title") or "网页媒体")[:72]
    tracks = entry.get("formats") or [entry]
    images = image_formats(tracks, title, str(entry.get("id") or title))
    metadata = {"title": title, "author": str(entry.get("uploader") or entry.get("uploader_id") or "")[:120],
                "date": str(entry.get("upload_date") or "")[:16], "id": str(entry.get("id") or "")[:100],
                "channel": str(entry.get("channel") or "")[:120], "bvid": str(entry.get("display_id") or "")[:100]}
    if images:
        for image in images:
            image["naming"] = metadata
        return images
    audio_candidates = [f for f in tracks if isinstance(f,dict) and not f.get("has_drm")
                        and f.get("vcodec") == "none" and f.get("acodec") not in (None,"none")
                        and f.get("ext") in ("m4a","mp4") and http_url(f.get("url"))
                        and f.get("protocol","https") in ("http","https") and not f.get("fragments")]
    audio_track = max(audio_candidates, key=lambda f: (f.get("language_preference") or 0, f.get("abr") or f.get("tbr") or 0), default=None)
    ordered = [t for t in reversed(tracks) if isinstance(t,dict)]
    # Within the same resolution keep AVC first for older phones.
    ordered.sort(key=lambda t: (t.get("height") or 0, codec_name(t.get("vcodec")) == "H.264"), reverse=True)
    for track in ordered:
        if not isinstance(track, dict) or track.get("has_drm"):
            continue
        url = http_url(track.get("url"))
        if not url:
            continue
        protocol = str(track.get("protocol") or urlsplit(url).scheme)
        video, audio = track.get("vcodec"), track.get("acodec")
        audio_only = video == "none" and audio not in ("none", None)
        kind = "http"
        adaptive = False
        if "m3u8" in protocol:
            manifest = http_url(track.get("manifest_url"))
            if audio == "none" and not manifest:
                continue
            # A separate audio rendition needs the master. A muxed variant is
            # independently playable and preserves the selected resolution.
            if audio == "none":
                url = manifest
                adaptive = True
            kind = "hls"
        elif "dash" in protocol:
            url = http_url(track.get("manifest_url"))
            if not url:
                continue
            kind = "dash"
            adaptive = True
        elif protocol in ("http","https") and video not in ("none",None) and audio == "none" and track.get("ext") == "mp4" and audio_track and not track.get("fragments"):
            kind = "tracks"
        elif protocol not in ("http","https") or (audio == "none" and not audio_only):
            continue
        if url in seen: continue
        seen.add(url)
        extension = str(track.get("ext") or "mp4").lower()
        if extension in ("htm","html","xhtml","json","xml","mhtml"): continue
        if not re.fullmatch(r"[a-z0-9]{1,6}", extension) or extension in ("m3u8", "mpd"):
            extension = "m4a" if audio_only else "mp4"
        height = 0 if adaptive else int(track.get("height") or 0)
        label = "音频" if audio_only else "自动画质" if adaptive else f"{height}p" if height else "原始媒体"
        if kind == "tracks" and codec_name(video):
            label += " · " + codec_name(video)
        if wanted_playlist:
            label = title + " · " + label
        headers = track.get("http_headers") or entry.get("http_headers") or {}
        result.append({"url": url, "kind": kind, "title": title, "ext": extension, "naming": metadata,
                       "height": height, "bitrate": int((track.get("tbr") or 0)*1000),
                       "rank": -1 if audio_only else int(codec_name(video) == "H.264"),
                       "live": kind == "hls" and (entry.get("is_live") is True or entry.get("live_status") == "is_live"),
                       "group": str(entry.get("id") or title) if wanted_playlist else "",
                       "label": label + " · " + ("MP4 含音频" if kind == "tracks" else kind.upper() if kind != "http" else extension.upper()),
                       "audioUrl": audio_track["url"] if kind == "tracks" else "",
                       "referer": http_url(headers.get("Referer")) or "",
                       "ua": str(headers.get("User-Agent") or "")[:512]})
        if len(result) == (1 if wanted_playlist else 36):
            break
    return result


def image_formats(tracks, title, group):
    images = []
    seen = set()
    for track in tracks:
        if not isinstance(track, dict) or track.get("has_drm"):
            continue
        extension = str(track.get("ext") or "").lower()
        if extension not in ("jpg", "jpeg", "png", "webp", "avif", "gif", "heic"):
            continue
        url = http_url(track.get("image_url") or track.get("url"))
        if not url or url in seen:
            continue
        seen.add(url)
        number = len(images) + 1
        headers = track.get("http_headers") or {}
        images.append({"url": url, "kind": "image", "title": title, "ext": extension,
                       "height": 0, "bitrate": 0, "rank": 0, "ordinal": number,
                       "group": f"{group}-image-{number}", "label": f"图片 {number}",
                       "audioUrl": "", "referer": http_url(headers.get("Referer")) or "",
                       "ua": str(headers.get("User-Agent") or "")[:512]})
        if number == 40:
            break
    return images


def extract_items(info):
    if not info:
        return []
    entries = info.get("entries")
    result = []
    used = 0
    for entry in (entries if entries is not None else [info]):
        if not isinstance(entry, dict):
            continue
        for item in formats(entry, entries is not None):
            used += len(item["url"]) + len(item["audioUrl"]) + len(item["referer"]) + len(item["ua"]) + 1024
            used += len(json.dumps(item.get("naming", {}), ensure_ascii=False).encode("utf-8"))
            if used > 220000:
                break
            result.append(item)
        if used > 220000 or len(result) >= 40:
            break
    return result


def inspect_once(extractor, options, page, cookies=()):
    try:
        with extractor(options) as client:
            if cookies:
                seed_extractor(client, cookies)
            info = client.extract_info(page, download=False)
            if info and info.get("has_drm"):
                return None, "drm"
            choices = extract_items(info)
            report = options["logger"]
            if choices:
                return choices, ""
            return None, "drm" if report.drm else "access" if report.access else "missing"
    except Exception as error:
        # Only use the raw extractor message to classify it. It may contain credentials.
        reason = str(error)
        if reported_drm(reason):
            return None, "drm"
        lower = reason.lower()
        if "twitter space ended and replay is disabled" in lower:
            return None, "space_no_replay"
        if "twitter space not started yet" in lower:
            return None, "space_upcoming"
        if authorization_failure(reason):
            return None, "access"
        if "unsupported url" in lower:
            return None, "unsupported"
        return None, "unavailable"


def resolve(wheel, page, user_agent, proxy, credential_snapshot=None):
    if not http_url(page):
        return '{"error":"请输入有效的网页链接"}'
    if wheel not in sys.path:
        sys.path.insert(0, wheel)
    from yt_dlp import YoutubeDL
    options = {
        "quiet": True, "logger": ProbeDiagnostics(), "cachedir": False,
        "skip_download": True, "noplaylist": True, "playlistend": 32, "socket_timeout": 12,
        "retries": 1, "extractor_retries": 1, "geo_bypass": False, "enable_file_urls": False,
        "allow_unplayable_formats": False, "ignore_no_formats_error": True, "js_runtimes": {},
        "http_headers": {"User-Agent": user_agent}, "remote_components": [],
    }
    parsed_page = urlsplit(page)
    page_host = (parsed_page.hostname or "").lower()
    if re.fullmatch(r"(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com", page_host) and parsed_page.path.startswith("/i/spaces/"):
        options["ignore_no_formats_error"] = False
    if page_host == "youtu.be" or page_host == "youtube.com" or page_host.endswith(".youtube.com"):
        options["extractor_args"] = {"youtube": {"player_client": ["android_vr", "mweb", "ios", "web"]}}
    if proxy is not None:
        options["proxy"] = proxy
    # A separate request arrives only after the public request reports an access failure.
    account = credential_snapshot is not None
    cookies = seeds_from_snapshot(credential_snapshot) if account else []
    if account and not cookies:
        return '{"error":"本机没有可用的站点会话，请在平台官方页面确认访问权限后重试","state":"access"}'
    choices, status = inspect_once(YoutubeDL, options, page, cookies)
    if choices:
        return json.dumps({"items": choices, "source": "account" if account else "guest"}, ensure_ascii=False)
    if status == "drm":
        return '{"error":"该作品含 DRM 保护，无法下载","state":"drm"}'
    if status == "space_no_replay":
        return '{"error":"这场 X Spaces 已结束，主持人未开放回放","state":"unavailable"}'
    if status == "space_upcoming":
        return '{"error":"这场 X Spaces 还未开始","state":"unavailable"}'
    if status == "access":
        return '{"error":"未取得可下载的媒体，请在平台官方页面确认访问权限后重试","state":"access"}'
    if status == "missing":
        return '{"error":"平台未返回可用媒体，可在原网页中选择媒体","state":"unavailable"}'
    if status == "unsupported":
        return '{"error":"当前解析组件无法识别该链接，可在原网页中选择媒体","state":"unsupported"}'
    return '{"error":"未能解析该网页，请检查网络或作品链接后重试","state":"unavailable"}'
