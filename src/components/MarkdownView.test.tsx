// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownView } from "@/components/MarkdownView";
import { findLiteralMatches } from "@/lib/textSearch";

afterEach(cleanup);

const ALIGNED_TABLE = [
  "| Left | Center | Right |",
  "| :--- | :---: | ---: |",
  "| a | b | 3000 |",
].join("\n");

function renderBody(body: string) {
  return render(
    <MarkdownView body={body} documentPath="notes/table.md" root="/library" />,
  );
}

describe("MarkdownView tables", () => {
  it("renders GFM tables with header cells and column alignment", () => {
    const { container } = renderBody(ALIGNED_TABLE);

    expect(
      [...container.querySelectorAll("thead th")].map(
        (cell) => cell.textContent,
      ),
    ).toEqual(["Left", "Center", "Right"]);
    expect(
      [...container.querySelectorAll<HTMLElement>("tbody td")].map(
        (cell) => cell.style.textAlign,
      ),
    ).toEqual(["left", "center", "right"]);
  });

  it("wraps every table in its own horizontal scroll container", () => {
    const { container } = renderBody(
      `${ALIGNED_TABLE}\n\nBetween tables.\n\n${ALIGNED_TABLE}`,
    );
    const tables = [...container.querySelectorAll("table")];

    expect(tables).toHaveLength(2);
    for (const table of tables) {
      expect(table.parentElement?.className).toBe("markdown-table-scroll");
    }
  });

  it("renders bare <br> tags in table cells as line breaks", () => {
    const { container } = renderBody(
      [
        "| Step | Notes |",
        "| --- | --- |",
        "| 1 | first line<br>second line |",
        "| 2 | a<br/>b<BR />c |",
      ].join("\n"),
    );

    expect(
      [...container.querySelectorAll("tbody td:nth-child(2)")].map(
        (cell) => cell.innerHTML,
      ),
    ).toEqual(["first line<br>second line", "a<br>b<br>c"]);
  });

  it("scrolls wide tables instead of breaking words inside cells", () => {
    const css = readFileSync(
      join(process.cwd(), "src/index.css"),
      "utf8",
    ).replace(/\s+/g, " ");

    expect(css).toMatch(
      /\.markdown-view \.markdown-table-scroll \{[^}]*overflow-x: auto;/,
    );
    expect(css).toMatch(
      /\.markdown-view th, \.markdown-view td \{[^}]*overflow-wrap: break-word;/,
    );
    expect(css).toMatch(
      /\.markdown-view th code, \.markdown-view td code \{[^}]*word-break: normal;/,
    );
  });
});

describe("MarkdownView raw HTML", () => {
  it("renders GitHub-style README HTML blocks", () => {
    const { container } = renderBody(
      [
        '<p align="center"><a href="./README.md">English</a> | 한국어</p>',
        "",
        '<p align="center">',
        '  <img src="https://img.shields.io/badge/a-b-C1734B" width="100%" alt="badge">',
        "</p>",
        "",
        '<p align="center">first line<br>second line</p>',
      ].join("\n"),
    );
    const paragraphs = [...container.querySelectorAll("p")];

    expect(
      paragraphs.map((paragraph) => paragraph.getAttribute("align")),
    ).toEqual(["center", "center", "center"]);
    expect(paragraphs[0]?.querySelector("a")?.getAttribute("href")).toBe(
      "./README.md",
    );
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe(
      "https://img.shields.io/badge/a-b-C1734B",
    );
    expect(image?.getAttribute("width")).toBe("100%");
    expect(image?.getAttribute("alt")).toBe("badge");
    expect(paragraphs[2]?.innerHTML).toBe("first line<br>second line");
    expect(container.textContent).not.toContain("<p");
  });

  it("renders bare and attributed <br> plus inline tags, keeping code spans literal", () => {
    const { container } = renderBody(
      'Use `<br>` or <b>bold</b> and a<br class="x">b.',
    );
    const paragraph = container.querySelector("p");

    expect(paragraph?.querySelector("code")?.textContent).toBe("<br>");
    expect(paragraph?.querySelector("b")?.textContent).toBe("bold");
    expect(paragraph?.querySelector("br")?.hasAttribute("class")).toBe(false);
  });

  it("strips scripts, event handlers, styles, and unsafe URLs", () => {
    const { container } = renderBody(
      [
        '<p onclick="steal()" style="color:red">safe</p>',
        "<script>steal()</script>",
        '<img src="https://example.com/a.png" onerror="steal()">',
        '<a href="javascript:steal()">bad</a>',
        '<iframe src="https://example.com"></iframe>',
      ].join("\n"),
    );

    expect(container.querySelector("script, iframe")).toBeNull();
    expect(container.querySelector("[onclick], [onerror], [style]")).toBeNull();
    expect(container.querySelector("a")?.hasAttribute("href")).toBe(false);
    expect(container.textContent).not.toContain("steal");
  });

  it("prefixes HTML ids and keeps footnote and fragment links working", () => {
    const { container } = renderBody(
      'Note[^1] and <a href="#top">top</a>\n\n<a name="top" id="top">anchor</a>\n\n[^1]: Footnote.',
    );
    const ids = [...container.querySelectorAll("[id]")].map((node) => node.id);

    for (const link of container.querySelectorAll<HTMLAnchorElement>(
      'a[href^="#"]',
    )) {
      const target = link.getAttribute("href")?.slice(1) ?? "";
      expect(target.startsWith("user-content-")).toBe(true);
      expect(ids).toContain(target);
    }
    expect(ids).toContain("user-content-top");
    expect(ids.some((id) => id.startsWith("user-content-user-content-"))).toBe(
      false,
    );
  });

  it("keeps links to ids that already carry the user-content- prefix working", () => {
    const { container } = renderBody(
      '[Top](#user-content-top)\n\n<a id="user-content-top">anchor</a>',
    );
    const ids = [...container.querySelectorAll("[id]")].map((node) => node.id);
    const target = container
      .querySelector<HTMLAnchorElement>('a[href^="#"]')
      ?.getAttribute("href")
      ?.slice(1);

    expect(target).toBeDefined();
    expect(ids).toContain(target);
  });

  it("drops picture sources with document-relative candidates so the img fallback loads", () => {
    const { container } = renderBody(
      [
        "<picture>",
        '  <source media="(prefers-color-scheme: dark)" srcset="https://example.com/dark.svg">',
        '  <source srcset="./preferred.png 2x, https://example.com/a.png 1x">',
        '  <img src="./fallback.png" alt="x">',
        "</picture>",
      ].join("\n"),
    );
    const sources = [...container.querySelectorAll("picture source")];

    expect(sources.map((source) => source.getAttribute("srcset"))).toEqual([
      "https://example.com/dark.svg",
    ]);
    expect(container.querySelector("picture img")?.getAttribute("alt")).toBe(
      "x",
    );
  });

  it("keeps remote picture sources whose URLs contain commas", () => {
    const { container } = renderBody(
      [
        "<picture>",
        '  <source srcset="https://example.com/a,b.png 1x,https://example.com/c.png 2x">',
        '  <source srcset="https://example.com/d.png 1x,./local.png 2x">',
        '  <img src="./fallback.png" alt="x">',
        "</picture>",
      ].join("\n"),
    );

    expect(
      [...container.querySelectorAll("picture source")].map((source) =>
        source.getAttribute("srcset"),
      ),
    ).toEqual(["https://example.com/a,b.png 1x,https://example.com/c.png 2x"]);
  });

  it("highlights Find matches inside rendered HTML", () => {
    const body =
      '<p align="center"><a href="./README.md">English</a> | 한국어</p>';
    const { container } = render(
      <MarkdownView
        body={body}
        documentPath="README.ko.md"
        findActiveIndex={0}
        findMatches={findLiteralMatches(body, "english")}
        root="/library"
      />,
    );

    expect(
      container.querySelector("mark.document-find-match.is-active")
        ?.textContent,
    ).toBe("English");
  });
});
