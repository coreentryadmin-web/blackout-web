import { test } from "node:test";
import assert from "node:assert/strict";
import { parseYoutubeFeed } from "./youtube-feed";

const entry = (id: string, title: string, link = `https://www.youtube.com/watch?v=${id}`) =>
  `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>${title}</title><link rel="alternate" href="${link}"/><published>2026-12-20T15:00:00+00:00</published></entry>`;

test("parseYoutubeFeed: reads id/title/published, decodes entities, keeps feed order", () => {
  const xml = `<feed><title>Blackout Trades</title>${entry("abcDEF12345", "SPX 0DTE &amp; GEX")}${entry("xyz_9876543", "Night Hawk")}</feed>`;
  const v = parseYoutubeFeed(xml);
  assert.deepEqual(v.map((x) => x.id), ["abcDEF12345", "xyz_9876543"]);
  assert.equal(v[0].title, "SPX 0DTE & GEX");
  assert.equal(v[0].published, "2026-12-20T15:00:00+00:00");
});

test("parseYoutubeFeed: skips Shorts, malformed entries, and respects the limit", () => {
  const xml = `<feed>${entry("short123456", "a short", "https://www.youtube.com/shorts/short123456")}<entry><title>no id</title></entry>${entry("aaaaaaaaaaa", "one")}${entry("bbbbbbbbbbb", "two")}</feed>`;
  assert.deepEqual(parseYoutubeFeed(xml, 1).map((x) => x.id), ["aaaaaaaaaaa"]);
  assert.deepEqual(parseYoutubeFeed("not xml"), []);
});

test("parseYoutubeFeed: decodes &amp; last (no double-unescape)", () => {
  const xml = `<feed>${entry("ccccccccccc", "A &amp;lt;b&amp;gt; tag")}</feed>`;
  assert.equal(parseYoutubeFeed(xml)[0].title, "A &lt;b&gt; tag");
});
