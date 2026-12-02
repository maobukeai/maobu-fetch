import test from "node:test";
import assert from "node:assert/strict";
import { readTargetCookies } from "./cookie-context.js";
import { getDownloadAuthHeaders } from "./interceptor.js";
import { buildNetscapeCookiesText, readQuarkCredentialJar, sendWithCurrentPageAuth } from "./auth-download.js";

test("CookieStore.tabIds selects private identity and never guesses the normal store", async () => {
  const calls = [];
  const api = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }, { id: "private", tabIds: [2] }],
    getAll: async (params) => { calls.push(params); return [{ name: "session", value: params.storeId }]; },
  };
  assert.equal((await readTargetCookies(api, "https://cdn.example/file", { tab: { id: 2, incognito: true } }))[0].value, "private");
  assert.deepEqual(await readTargetCookies(api, "https://cdn.example/file", { tab: { id: 99, incognito: true } }), []);
  assert.equal(calls.length, 1);
});

test("Download headers read only the final target; page/query credentials do not leak to CDN", async () => {
  const calls = [];
  const headers = await getDownloadAuthHeaders({
    url: "https://page.example/redirect?token=SOURCE", finalUrl: "https://cdn.example/file",
    referrer: "https://page.example/?pin=PAGE_PIN",
  }, { tab: { id: 1, url: "https://page.example/" }, cookies: {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async ({ url }) => { calls.push(url); return url.includes("page.example") ? [{ name: "secret", value: "SOURCE" }] : []; },
  } });
  assert.deepEqual(calls, ["https://cdn.example/file"]);
  assert.equal(headers.Cookie, undefined);
  assert.equal(headers["x-pin"], undefined);
  assert.equal(headers["x-qr-token"], undefined);
});

test("Cookies retain same-name path order and read only the actual frame partition", async () => {
  const calls = [];
  const api = {
    getAllCookieStores: async () => [{ id: "private", tabIds: [2] }],
    getPartitionKey: async (details) => { assert.deepEqual(details, { tabId: 2, frameId: 0 }); return { partitionKey: { topLevelSite: "https://page.example", hasCrossSiteAncestor: false } }; },
    getAll: async (params) => {
      calls.push(params);
      return params.partitionKey
        ? [{ name: "partition", value: "MATCH", domain: "cdn.example", path: "/", partitionKey: params.partitionKey }]
        : [{ name: "sid", value: "ROOT", path: "/" }, { name: "sid", value: "NESTED", path: "/files" }, { name: "wrong", value: "NO", domain: "other.example" }];
    },
  };
  const result = await readTargetCookies(api, "https://cdn.example/files/video.mp4", { tab: { id: 2 } });
  assert.deepEqual(result.map((cookie) => cookie.value), ["NESTED", "ROOT", "MATCH"]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].partitionKey.topLevelSite, "https://page.example");
});

test("One-shot download does not borrow page Cookie when the user enters another target", async () => {
  const calls = [];
  const result = await sendWithCurrentPageAuth({
    url: "https://cdn.example/file", pageUrl: "https://account.example/private", tab: { id: 1 },
    cookiesApi: { getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }], getAll: async ({ url }) => { calls.push(url); return []; } },
    sendMessage: async () => { throw new Error("must not send without matching credentials"); },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(calls, ["https://cdn.example/file"]);
});

test("Netscape export preserves host/path scope and never turns CHIPS into unpartitioned credentials", () => {
  const text = buildNetscapeCookiesText([
    { name: "host", value: "HOST", domain: "www.youtube.com", hostOnly: true, secure: false, path: "/private" },
    { name: "domain", value: "DOMAIN", domain: ".youtube.com", hostOnly: false, secure: true },
    { name: "partition", value: "MUST_NOT_EXPORT", domain: ".youtube.com", partitionKey: { topLevelSite: "https://other.example" } },
  ], "https://www.youtube.com/private");
  assert.match(text, /www.youtube.com\tFALSE\t\/private\tFALSE/);
  assert.match(text, /\.youtube.com\tTRUE\t\/\tTRUE/);
  assert.equal(text.includes("MUST_NOT_EXPORT"), false);
});

test("Explicit Quark sync reads only official APIs in the tab's regular store and preserves cookie scope", async () => {
  const requests = [];
  const tab = { id: 12, incognito: false, url: "https://pan.quark.cn/s/fixture" };
  const api = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [12] }, { id: "private", tabIds: [13] }],
    getAll: async (request) => {
      requests.push(request);
      return [
        { name: "shared", value: "PARENT", domain: ".quark.cn", hostOnly: false, secure: true },
        { name: "pc", value: "EXACT", domain: "drive-pc.quark.cn", hostOnly: true, secure: true,
          path: "/1/clouddrive/file/download", expirationDate: 2000000000 },
        { name: "homepage", value: "HOST_ONLY_PAGE", domain: "pan.quark.cn", hostOnly: true },
        { name: "partition", value: "PARTITIONED", domain: ".quark.cn", hostOnly: false,
          partitionKey: { topLevelSite: "https://pan.quark.cn" } },
        { name: "injected", value: "UNSAFE\njunk", domain: ".quark.cn", hostOnly: false },
        { name: "foreign", value: "FOREIGN", domain: ".cn", hostOnly: false },
        { name: "unknown", value: "UNKNOWN_SCOPE" },
      ];
    },
  };
  assert.equal(await readQuarkCredentialJar(api, tab), [
    "# Netscape HTTP Cookie File",
    ".quark.cn\tTRUE\t/\tTRUE\t0\tshared\tPARENT",
    "drive-pc.quark.cn\tFALSE\t/1/clouddrive/file/download\tTRUE\t2000000000\tpc\tEXACT",
    "",
  ].join("\n"));
  assert.deepEqual(requests, [
    "https://drive.quark.cn/1/clouddrive/share/sharepage/token",
    "https://drive.quark.cn/1/clouddrive/share/sharepage/detail",
    "https://drive.quark.cn/1/clouddrive/share/sharepage/save",
    "https://drive.quark.cn/1/clouddrive/task",
    "https://drive-pc.quark.cn/1/clouddrive/file/download",
  ].map((url) => ({ url, storeId: "normal" })));
  assert.equal(await readQuarkCredentialJar(api, { ...tab, id: 13, incognito: true }), "");
  assert.equal(await readQuarkCredentialJar(api, { ...tab, id: 999 }), "");
  assert.equal(await readQuarkCredentialJar(api, { ...tab, url: "https://pan.quark.cn.other.example/" }), "");
  assert.equal(requests.length, 5);
  assert.equal(await readQuarkCredentialJar({ ...api, getAll: async () => { throw new Error("SECRET_VALUE"); } }, tab), "");
});

test("Explicitly non-incognito closed-tab download falls back to store 0 without leaking private or unknown context", async () => {
  const api = {
    getAllCookieStores: async () => [{ id: "0", tabIds: [1] }, { id: "1", tabIds: [2] }],
    getAll: async (params) => [{ name: "sid", value: params.storeId }],
  };
  const normalClosedTab = await readTargetCookies(api, "https://cdn.example/file", { tabId: -1, incognito: false });
  assert.equal(normalClosedTab[0]?.value, "0");
  assert.deepEqual(await readTargetCookies(api, "https://cdn.example/file", { tabId: -1, incognito: true }), []);
  assert.deepEqual(await readTargetCookies(api, "https://cdn.example/file", { tabId: -1 }), []);
});
