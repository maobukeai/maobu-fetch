import json
import sys
import unittest
from http.cookiejar import CookieJar
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app/src/main/python"))

import maobu_probe
from maobu_media_session import seed_extractor, seeds_from_snapshot


PAGE = "https://www.ixigua.com/1234567890987654321"
SNAPSHOT = '{"www.ixigua.com":"SESSION=synthetic-account"}'
VIDEO = {"title": "Public sample", "url": "https://media.example/video.mp4",
         "ext": "mp4", "vcodec": "avc1", "acodec": "aac", "height": 720}


class Extractor:
    def __init__(self, options):
        self.cookiejar = CookieJar()
        self.logger = options.get("logger")

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class SessionTests(unittest.TestCase):
    def probe(self, *answers, session=None):
        calls = []
        remaining = iter(answers)

        def extract(extractor, page, download):
            calls.append([c.value for c in extractor.cookiejar])
            answer = next(remaining)
            if isinstance(answer, tuple):
                warning, answer = answer
                extractor.logger.warning(warning)
            if isinstance(answer, Exception):
                raise answer
            return answer

        class Module:
            YoutubeDL = Extractor

        with patch.dict(sys.modules, {"yt_dlp": Module}), patch.object(Extractor, "extract_info", extract, create=True):
            result = json.loads(maobu_probe.resolve(sys.path[0], PAGE, "Test UA", "", session))
        return calls, result

    def test_public_success_never_includes_account(self):
        calls, result = self.probe(VIDEO)
        self.assertEqual(calls, [[]])
        self.assertEqual(result["source"], "guest")
        self.assertEqual(result["items"][0]["height"], 720)

    def test_access_refusal_retries_with_account(self):
        calls, refused = self.probe(ValueError("Cookies (not necessarily logged in) are needed"))
        self.assertEqual(calls, [[]])
        self.assertEqual(refused["state"], "access")
        calls, result = self.probe(VIDEO, session=SNAPSHOT)
        self.assertEqual(calls, [["synthetic-account"]])
        self.assertEqual(result["source"], "account")
        self.assertNotIn("synthetic-account", json.dumps(result))

    def test_empty_or_invalid_account_does_not_start_a_network_probe(self):
        for session in ("{}", "invalid-json"):
            calls, result = self.probe(session=session)
            self.assertEqual(calls, [])
            self.assertEqual(result["state"], "access")

    def test_empty_formats_and_generic_login_hints_are_not_access_requests(self):
        for response in ({"formats": []}, ValueError("Connection timed out. See login troubleshooting."),
                         ("See login troubleshooting", {"formats": []})):
            calls, result = self.probe(response)
            self.assertEqual(calls, [[]])
            self.assertEqual(result["state"], "unavailable")

    def test_extractor_warning_can_signal_access_without_hiding_public_formats(self):
        detail = "Sign in to confirm you are allowed to watch"
        calls, result = self.probe((detail, {"formats": []}))
        self.assertEqual(calls, [[]])
        self.assertEqual(result["state"], "access")
        calls, result = self.probe((detail, VIDEO))
        self.assertEqual(calls, [[]])
        self.assertEqual(result["source"], "guest")

    def test_drm_and_rate_limit_stop_before_account(self):
        for detail, state in (("This video is DRM protected", "drm"), ("HTTP Error 429", "unavailable")):
            calls, result = self.probe(ValueError(detail))
            self.assertEqual(calls, [[]])
            self.assertEqual(result["state"], state)

    def test_account_cookies_are_exact_host_and_https_only(self):
        extractor = Extractor({})
        seed_extractor(extractor, seeds_from_snapshot(SNAPSHOT))
        for url, expected in ((PAGE, "SESSION=synthetic-account"),
                ("http://www.ixigua.com/1", None), ("https://other.www.ixigua.com/1", None),
                ("https://www.ixigua.com.example.test/1", None), ("https://media.example/1", None)):
            request = Request(url)
            extractor.cookiejar.add_cookie_header(request)
            self.assertEqual(request.get_header("Cookie"), expected)

    def test_gallery_preserves_order_and_distinct_choices(self):
        urls = ["https://media.example/a.webp", "https://media.example/b.jpg"]
        entry = {"title": "Gallery", "thumbnail": "https://media.example/cover.jpg", "formats": [
            {"url": urls[0], "ext": "webp"}, {"url": urls[1], "ext": "jpg"},
            {"url": urls[0], "ext": "webp"}]}
        images = maobu_probe.formats(entry, False)
        self.assertEqual([item["url"] for item in images], urls)
        self.assertEqual([item["ordinal"] for item in images], [1, 2])
        self.assertEqual(len({item["group"] for item in images}), 2)

    def test_hls_master_is_adaptive_and_active_live_is_recordable(self):
        stream = {"url": "https://media.example/video.m3u8", "protocol": "m3u8_native",
                  "manifest_url": "https://media.example/master.m3u8", "vcodec": "avc1",
                  "acodec": "none", "height": 1080}
        [live] = maobu_probe.formats({"formats": [stream], "live_status": "is_live"}, False)
        self.assertEqual(live["url"], stream["manifest_url"])
        self.assertEqual(live["height"], 0)
        self.assertTrue(live["live"])

    def test_x_spaces_states_and_audio_tbr_fallback(self):
        for err, expected in (
            ("Twitter Space ended and replay is disabled", "未开放回放"),
            ("Twitter Space not started yet", "还未开始"),
        ):
            _, result = self.probe(ValueError(err))
            self.assertEqual(result["state"], "unavailable")
            self.assertIn(expected, result["error"])
        tracks = [
            {"url": "https://media.example/v.mp4", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "height": 1080},
            {"url": "https://media.example/a-low.m4a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "tbr": 64},
            {"url": "https://media.example/a-hi.m4a", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "tbr": 192},
        ]
        [paired] = [f for f in maobu_probe.formats({"formats": tracks}, False) if f["kind"] == "tracks"]
        self.assertEqual(paired["audioUrl"], "https://media.example/a-hi.m4a")


if __name__ == "__main__":
    unittest.main()
