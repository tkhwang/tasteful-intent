import { describe, expect, it } from "vitest";
import { parseMarkdown, serializeMarkdown, withUpdatedBody } from "./markdown";

const FALLBACK = "2026-12-01T00:00:00.000Z";
const SAVED_AT = "2026-12-16T09:00:00.000Z";

// The save and rename paths both write `serialize(withUpdatedBody(parse()))`.
function save(content: string, body: string): string {
  return serializeMarkdown(
    withUpdatedBody(parseMarkdown(content, FALLBACK), body, SAVED_AT),
  );
}

function bodyOf(content: string): string {
  return parseMarkdown(content, FALLBACK).body;
}

describe("canonical Markdown", () => {
  it("round-trips created, updated, and the body without legacy metadata", () => {
    const document = {
      created: "2026-08-02T03:04:05.000Z",
      updated: "2026-08-02T04:05:06.000Z",
      body: "# 의도\n\n내가 선택하려는 방향입니다.\n",
    };

    const serialized = serializeMarkdown(document);

    expect(serialized).toBe(
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z\n---\n\n# 의도\n\n내가 선택하려는 방향입니다.\n",
    );
    expect(parseMarkdown(serialized)).toMatchObject(document);
    expect(serialized).not.toContain("title:");
    expect(serialized).not.toContain("tags:");
  });

  it("uses fallback timestamps for a new plain Markdown file", () => {
    const parsed = parseMarkdown("# 새 메모", "2026-08-02T05:06:07.000Z");

    expect(parsed).toMatchObject({
      created: "2026-08-02T05:06:07.000Z",
      updated: "2026-08-02T05:06:07.000Z",
      body: "# 새 메모",
    });
  });
});

describe("saving an app-format document", () => {
  // App format: the frontmatter holds exactly `created` and `updated`, both
  // UTC `YYYY-MM-DDTHH:mm:ss.sssZ`, as the app writes them.
  const appDocument =
    "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z\n---\n\n# 의도\n";

  it("refreshes only updated and keeps created", () => {
    expect(save(appDocument, "# 바뀐 의도\n")).toBe(
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-12-16T09:00:00.000Z\n---\n\n# 바뀐 의도\n",
    );
  });

  it("starts added body text on a new line after an EOF closing delimiter", () => {
    const content =
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z\n---";

    expect(save(content, "본문")).toBe(
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-12-16T09:00:00.000Z\n---\n본문",
    );
  });

  it("leaves a typed leading blank line editable after reopening", () => {
    const saved = save(appDocument, "\n# 의도\n");

    expect(bodyOf(saved)).toBe("\n# 의도\n");
    expect(save(saved, "# 의도\n")).toBe(
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-12-16T09:00:00.000Z\n---\n\n# 의도\n",
    );
  });

  it("keeps the existing separator between frontmatter and body", () => {
    const compact =
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z\n---\n# 의도\n";

    expect(save(compact, "# 바뀐 의도\n")).toBe(
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-12-16T09:00:00.000Z\n---\n# 바뀐 의도\n",
    );
  });
});

describe("saving a document without frontmatter", () => {
  it("writes only the edited body without adding a header or final newline", () => {
    expect(save("# 문서", "# 변경")).toBe("# 변경");
  });

  it("keeps a final newline that the body already has", () => {
    expect(save("# 문서\n", "# 변경\n")).toBe("# 변경\n");
  });

  it("keeps CRLF line endings when the editor hands back LF", () => {
    const content = "# 문서\r\n\r\n본문\r\n";

    expect(save(content, bodyOf(content))).toBe(content);
    expect(save(content, "# 변경\n\n본문\n")).toBe("# 변경\r\n\r\n본문\r\n");
  });

  it("treats a leading horizontal rule as body, not frontmatter", () => {
    const content = "---\n\n첫 문단\n\n---\n\n둘째 문단\n";

    expect(bodyOf(content)).toBe(content);
    expect(save(content, bodyOf(content))).toBe(content);
  });

  it("treats a fenced block that is not a YAML mapping as body", () => {
    const content = "---\n첫 문단\n---\n\n둘째 문단\n";

    expect(() => parseMarkdown(content, FALLBACK)).not.toThrow();
    expect(bodyOf(content)).toBe(content);
    expect(save(content, `${content}추가\n`)).toBe(`${content}추가\n`);
  });

  it("treats a fenced block with invalid YAML as body", () => {
    const content = "---\ntitle: [닫히지 않음\n---\n\n본문\n";

    expect(() => parseMarkdown(content, FALLBACK)).not.toThrow();
    expect(bodyOf(content)).toBe(content);
    expect(save(content, bodyOf(content))).toBe(content);
  });
});

describe("saving a document with external frontmatter", () => {
  const external = [
    "---",
    "# 외부 도구가 쓴 헤더",
    "title: 설계 메모",
    "tags:",
    "  - 편집",
    "  - 저장",
    "status:   draft",
    "---",
    "",
    "",
    "# 설계",
    "",
    "본문",
    "",
  ].join("\n");
  const header = external.slice(0, external.indexOf("# 설계"));

  it("keeps keys, order, comments, spacing, and the blank lines before the body", () => {
    expect(save(external, "\n# 설계\n\n고친 본문\n")).toBe(
      `${header}# 설계\n\n고친 본문\n`,
    );
  });

  it("exposes blank lines beyond the first separator line as body", () => {
    expect(bodyOf(external)).toBe("\n# 설계\n\n본문\n");
  });

  it("is stable when saved again after reopening", () => {
    const once = save(external, "\n# 설계\n\n고친 본문\n");

    expect(bodyOf(once)).toBe("\n# 설계\n\n고친 본문\n");
    expect(save(once, bodyOf(once))).toBe(once);
  });

  it("accepts a non-UTC date and leaves it untouched", () => {
    const content = "---\nupdated: 2026-12-16\n---\n\n# 외부 문서\n";

    expect(() => parseMarkdown(content, FALLBACK)).not.toThrow();
    expect(save(content, "# 고친 문서\n")).toBe(
      "---\nupdated: 2026-12-16\n---\n\n# 고친 문서\n",
    );
  });

  it("does not manage timestamps when app fields sit beside other keys", () => {
    const content =
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z\ntags: [편집]\n---\n\n본문\n";

    expect(save(content, "고친 본문\n")).toBe(
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z\ntags: [편집]\n---\n\n고친 본문\n",
    );
  });

  it("does not manage timestamps when the app fields carry a YAML comment", () => {
    const content =
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z # 수동\n---\n\n본문\n";

    expect(save(content, "고친 본문\n")).toBe(
      "---\ncreated: 2026-08-02T03:04:05.000Z\nupdated: 2026-08-02T04:05:06.000Z # 수동\n---\n\n고친 본문\n",
    );
  });

  it("starts added body text on a new line after an EOF closing delimiter", () => {
    const content = "---\ntitle: Note\n---";

    expect(save(content, "")).toBe(content);
    expect(save(content, "Body\n")).toBe("---\ntitle: Note\n---\nBody\n");
    expect(bodyOf(save(content, "Body\n"))).toBe("Body\n");
  });

  it("keeps CRLF in both the header and the body", () => {
    const content = "---\r\ntitle: 메모\r\n---\r\n\r\n본문\r\n";

    expect(bodyOf(content).replace(/\r\n/g, "\n")).toBe("본문\n");
    expect(save(content, "고친 본문\n")).toBe(
      "---\r\ntitle: 메모\r\n---\r\n\r\n고친 본문\r\n",
    );
  });
});
