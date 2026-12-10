// フィード（RSS 2.0 / RSS 1.0 / Atom）の読み取り（Node 側）。
// 標準ライブラリだけで動くよう、XML を DOM にせず、要素名を指定して取り出す。
// 名前空間の接頭辞は無視する（dc:date も date として扱う）。

export interface FeedItem {
  title: string;
  link: string;
  date?: string; // ISO 8601
  source?: string; // 配信元（Google ニュースの <source> など）
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** 文字参照を戻し、CDATA の囲いと、中に残ったタグを取り除く */
export function cleanText(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** <tag>…</tag>（接頭辞つきでも可）の中身。なければ undefined */
function inner(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`, "i").exec(xml);
  return m ? m[1] : undefined;
}

/** Atom の <link href="…"> から、href を取る（rel="alternate" を優先） */
function atomLink(xml: string): string | undefined {
  const links = [...xml.matchAll(/<link\b([^>]*)\/?>/gi)].map((m) => m[1]);
  const pick = links.find((a) => /rel=["']alternate["']/i.test(a)) ?? links.find((a) => !/rel=/i.test(a)) ?? links[0];
  return pick ? /href=["']([^"']+)["']/i.exec(pick)?.[1] : undefined;
}

function toIso(s?: string): string | undefined {
  if (!s) return undefined;
  const t = Date.parse(cleanText(s));
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/** フィードの文字列から、item（RSS）または entry（Atom）を取り出す */
export function parseFeed(xml: string): FeedItem[] {
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]);
  const out: FeedItem[] = [];
  for (const b of blocks) {
    const title = cleanText(inner(b, "title") ?? "");
    const linkText = inner(b, "link");
    const link = cleanText(linkText ?? "") || atomLink(b) || "";
    if (!title || !link) continue;
    out.push({
      title,
      link: link.replace(/&amp;/g, "&"),
      date: toIso(inner(b, "pubDate") ?? inner(b, "date") ?? inner(b, "published") ?? inner(b, "updated")),
      source: cleanText(inner(b, "source") ?? "") || undefined,
    });
  }
  return out;
}

/** 絞り込み（タイトルにキーワードを含む）と、新しい順の並べ替え */
export function filterAndSort(items: FeedItem[], keyword: string, limit = 5): FeedItem[] {
  const norm = (s: string) => s.toLowerCase().replace(/[\s\-_.・!?！？'"’]/g, "");
  const k = norm(keyword);
  return items
    .filter((i) => !k || norm(i.title).includes(k))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
    .slice(0, limit);
}
