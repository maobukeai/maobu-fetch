"""Hold local WebView cookies in a second, HTTPS-only extractor session."""
import json
import re
from http.cookiejar import Cookie, DefaultCookiePolicy


def authorization_failure(detail):
    return bool(re.search(
        r"\b(?:log[ -]?in|sign[ -]?in|authentication) (?:is )?(?:required|needed)\b|"
        r"\b(?:please|must|need to) (?:log[ -]?in|sign[ -]?in|authenticate)\b|"
        r"\b(?:log[ -]?in|sign[ -]?in) to (?:view|watch|confirm|download|access)\b|"
        r"\brequires? (?:a |an |your )?(?:account|authentication|cookies?)\b|"
        r"\bage[ -]restricted\b|\bmembers[ -]only\b|\bprivate (?:video|post)\b|\bhttp error (?:401|403)\b|"
        r"cookies? \(not necessarily logged in\) (?:are |is )?needed|"
        r"(?:fresh )?cookies? (?:are |is )?(?:required|needed)|需要登录|请先登录|登录后|账号权限|仅会员",
        detail, re.IGNORECASE,
    ))


def reported_drm(detail):
    return bool(re.search(r"drm[ -]?protect|protected by drm|drm 保护", detail, re.IGNORECASE))


def seeds_from_snapshot(snapshot):
    try:
        data = json.loads(snapshot or "{}")
    except (TypeError, ValueError):
        return []
    if not isinstance(data, dict):
        return []
    cookies = []
    for host, header in list(data.items())[:12]:
        if (not isinstance(host, str) or not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", host)
                or not isinstance(header, str) or len(header) > 16384):
            continue
        for part in header.split(";"):
            name, separator, value = part.strip().partition("=")
            if (not separator or not re.fullmatch(r"[!#$%&'*+\-.^_`|~0-9A-Za-z]+", name)
                    or any(ord(c) < 32 or ord(c) == 127 for c in value)):
                continue
            cookies.append(Cookie(0, name, value, None, False, host, False, False, "/",
                                  True, True, None, True, None, None, {}))
    return cookies


def seed_extractor(client, cookies):
    # http.cookiejar normally lets a host-only cookie flow to subdomains; WebView
    # already told us exactly which HTTPS hosts may receive the stored names.
    client.cookiejar.set_policy(DefaultCookiePolicy(
        strict_ns_domain=DefaultCookiePolicy.DomainStrictNonDomain))
    for cookie in cookies:
        client.cookiejar.set_cookie(cookie)
