import {
  mergeTelegramPosts,
  normalizeTelegramUrl,
  TELEGRAM_MESSAGE_LIMIT,
  telegramFiles,
  telegramInput,
} from "./telegram-downloads";

function equal(actual: unknown, expected: unknown, label = "") {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

equal(
  normalizeTelegramUrl("http://www.t.me/s/TelegramTips/4/298?single=1，"),
  "https://t.me/s/TelegramTips/4/298?single=1",
  "http www topic trailing punctuation"
);
equal(
  normalizeTelegramUrl("tg://resolve?domain=TelegramTips&post=298&single=1"),
  "https://t.me/TelegramTips/298?single=1",
  "tg resolve post"
);
equal(
  normalizeTelegramUrl("tg://resolve?domain=TelegramTips"),
  "https://t.me/TelegramTips",
  "tg resolve channel"
);
equal(
  normalizeTelegramUrl("tg://privatepost?channel=123456&post=789&thread=12"),
  "https://t.me/c/123456/12/789?thread=12",
  "tg privatepost"
);
equal(
  normalizeTelegramUrl("tg://resolve?domain=TelegramTips&post=298&single=bad%26x=1&comment=evil&t=1m20s"),
  "https://t.me/TelegramTips/298?single=&t=1m20s",
  "tg scheme strips injected query params"
);

equal(
  telegramInput(["https://t.me/TelegramTips/298?single=1&t=12"]),
  { kind: "messages", urls: ["https://t.me/TelegramTips/298?single=1&t=12"] },
  "preserves ?single and ?t"
);
equal(
  telegramInput(["http://www.t.me/s/TelegramTips/4/298?single，"]),
  { kind: "messages", urls: ["https://t.me/TelegramTips/4/298?single="] },
  "topic under /s/"
);
equal(
  telegramInput(["https://t.me/c/123456/7/9?single"]),
  { kind: "authorized", url: "https://t.me/c/123456/7/9?single=" },
  "private topic message"
);
equal(
  telegramInput(["https://t.me/c/123456"]),
  { kind: "authorized", url: "https://t.me/c/123456" },
  "private group root scope"
);
equal(
  telegramInput(["tg://privatepost?channel=123456&post=99"]),
  { kind: "authorized", url: "https://t.me/c/123456/99" },
  "tg privatepost authorized"
);
equal(
  telegramInput(["https://t.me/TelegramTips/298?comment=313"]),
  { kind: "authorized", url: "https://t.me/TelegramTips/298?comment=313" },
  "comment thread authorized"
);
equal(
  telegramInput(["http://telegram.dog/TelegramTips。"]),
  { kind: "history", url: "https://t.me/s/TelegramTips" },
  "channel scope"
);
equal(
  telegramInput(["https://example.org/file.zip"]),
  undefined,
  "non-telegram ignored"
);
equal(
  telegramInput(["https://t.me/+secretInvite"])?.kind,
  "invalid",
  "invite link rejected"
);
const tooMany = Array.from({ length: TELEGRAM_MESSAGE_LIMIT + 1 }, (_, i) => `https://t.me/TelegramTips/${i + 1}`);
equal(telegramInput(tooMany)?.kind, "invalid", "over message limit");

const posts = [
  {
    url: "https://t.me/TelegramTips/1",
    title: "Post 1",
    attachments: [
      { url: "https://cdn4.telesco.pe/file/a.mp4", kind: "video" as const, filename: "a.mp4", bytes: 10 },
      { url: "https://cdn1.cdn-telegram.org/file/b.jpg", kind: "image" as const, filename: "b.jpg", bytes: 20 },
    ],
  },
  {
    url: "https://t.me/TelegramTips/2",
    title: "Post 2",
    attachments: [
      { url: "https://cdn1.cdn-telegram.org/file/b.jpg", kind: "image" as const, filename: "b.jpg", bytes: 20 },
    ],
  },
];
equal(telegramFiles(posts).length, 2, "deduplicates attachment urls");
equal(
  mergeTelegramPosts([posts[0]], [{ ...posts[0], title: "Updated" }, posts[1]]).map(p => p.title),
  ["Updated", "Post 2"],
  "merges posts by url"
);
