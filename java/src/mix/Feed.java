package mix;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

/**
 * フィード（RSS 2.0 / RSS 1.0 / Atom）の読み取り。XML を DOM で読む。
 * 要素名を指定して取り出す。
 * 名前空間の接頭辞は無視する（dc:date も date として扱う）。
 */
final class Feed {
    private Feed() {}

    record Item(String title, String link, String date, String source) {}

    private static final DateTimeFormatter ISO_MS = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).withZone(ZoneOffset.UTC);

    /** 中に残ったタグを取り除き、空白を1つにまとめる */
    static String cleanText(String s) {
        // JavaScript の \s と同じく、全角空白・NBSP・BOM も空白として扱う
        return s.replaceAll("<[^>]*>", "").replaceAll("(?U)[\\s\\uFEFF]+", " ").trim();
    }

    private static String localName(Node n) {
        String name = n.getNodeName();
        int c = name.indexOf(':');
        return (c >= 0 ? name.substring(c + 1) : name).toLowerCase(Locale.ROOT);
    }

    /** 親の下で、最初に見つかった（文書の順で）、指定した名前の要素 */
    private static Element first(Element parent, String name) {
        NodeList all = parent.getElementsByTagName("*");
        for (int i = 0; i < all.getLength(); i++) {
            Element e = (Element) all.item(i);
            if (localName(e).equals(name)) return e;
        }
        return null;
    }

    private static List<Element> all(Element parent, String name) {
        List<Element> out = new ArrayList<>();
        NodeList nl = parent.getElementsByTagName("*");
        for (int i = 0; i < nl.getLength(); i++) {
            Element e = (Element) nl.item(i);
            if (localName(e).equals(name)) out.add(e);
        }
        return out;
    }

    private static String textOf(Element e) { return e == null ? "" : cleanText(e.getTextContent()); }

    /** Atom の <link href="…"> から、href を取る（rel="alternate" を優先） */
    private static String atomLink(Element block) {
        List<Element> links = all(block, "link");
        Element pick = null;
        for (Element l : links) if ("alternate".equalsIgnoreCase(l.getAttribute("rel"))) { pick = l; break; }
        if (pick == null) for (Element l : links) if (!l.hasAttribute("rel")) { pick = l; break; }
        if (pick == null && !links.isEmpty()) pick = links.get(0);
        return pick == null ? "" : pick.getAttribute("href");
    }

    /** 日付（RFC 822 または ISO 8601）を、ISO 8601（ミリ秒つき、UTC）にそろえる。読めなければ null */
    static String toIso(String raw) {
        if (raw == null) return null;
        String s = cleanText(raw);
        if (s.isEmpty()) return null;
        try { return ISO_MS.format(ZonedDateTime.parse(s, DateTimeFormatter.RFC_1123_DATE_TIME)); } catch (Exception ignore) { /* 次の形式 */ }
        try { return ISO_MS.format(OffsetDateTime.parse(s)); } catch (Exception ignore) { /* 次の形式 */ }
        try { return ISO_MS.format(Instant.parse(s)); } catch (Exception ignore) { /* 読めない */ }
        return null;
    }

    private static Document parseXml(String xml) throws Exception {
        // 定義されていない文字参照（&nbsp; など）は XML では読めないので、先に直す
        String fixed = xml.replace("&nbsp;", "&#160;")
                .replaceAll("&(?!(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)", "&amp;");
        DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
        f.setNamespaceAware(false);
        f.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true); // 外部実体の読み込みを防ぐ
        f.setExpandEntityReferences(false);
        DocumentBuilder b = f.newDocumentBuilder();
        return b.parse(new ByteArrayInputStream(fixed.getBytes(StandardCharsets.UTF_8)));
    }

    /** フィードの文字列から、item（RSS）または entry（Atom）を取り出す */
    static List<Item> parse(String xml) throws Exception {
        Document doc = parseXml(xml);
        Element root = doc.getDocumentElement();
        List<Element> blocks = new ArrayList<>();
        blocks.addAll(allBlocks(root));
        List<Item> out = new ArrayList<>();
        for (Element b : blocks) {
            String title = textOf(first(b, "title"));
            Element linkEl = first(b, "link");
            String link = textOf(linkEl);
            if (link.isEmpty()) link = atomLink(b);
            if (title.isEmpty() || link.isEmpty()) continue;
            Element dateEl = first(b, "pubdate");
            if (dateEl == null) dateEl = first(b, "date");
            if (dateEl == null) dateEl = first(b, "published");
            if (dateEl == null) dateEl = first(b, "updated");
            String src = textOf(first(b, "source"));
            out.add(new Item(title, link, dateEl == null ? null : toIso(dateEl.getTextContent()), src.isEmpty() ? null : src));
        }
        return out;
    }

    /** 文書の順で、item と entry の要素を集める（root 自身も対象） */
    private static List<Element> allBlocks(Element root) {
        List<Element> out = new ArrayList<>();
        NodeList nl = root.getElementsByTagName("*");
        for (int i = 0; i < nl.getLength(); i++) {
            Element e = (Element) nl.item(i);
            String n = localName(e);
            if (n.equals("item") || n.equals("entry")) out.add(e);
        }
        return out;
    }

    private static String norm(String s) {
        return s.toLowerCase(Locale.ROOT).replaceAll("(?U)[\\s\\uFEFF\\-_.・!?！？'\"’]", "");
    }

    /** 絞り込み（タイトルにキーワードを含む）と、新しい順の並べ替え */
    static List<Item> filterAndSort(List<Item> items, String keyword, int limit) {
        String k = norm(keyword);
        List<Item> out = new ArrayList<>();
        for (Item i : items) if (k.isEmpty() || norm(i.title()).contains(k)) out.add(i);
        out.sort(Comparator.comparing((Item i) -> i.date() == null ? "" : i.date()).reversed());
        return out.size() > limit ? new ArrayList<>(out.subList(0, limit)) : out;
    }
}
