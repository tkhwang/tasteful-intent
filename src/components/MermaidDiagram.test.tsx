// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownView } from "@/components/MarkdownView";
import { whenMermaidDiagramsSettled } from "@/components/MermaidDiagram";
import { findLiteralMatches } from "@/lib/textSearch";

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock("mermaid", () => ({ default: mermaidMock }));

function deferredRender() {
  let finish: (svg: string) => void = () => {};
  mermaidMock.render.mockImplementationOnce(
    (_id: string, text: string) =>
      new Promise((resolve) => {
        finish = (svg) => resolve({ svg: svg || `<svg>${text}</svg>` });
      }),
  );
  return (svg = "") => finish(svg);
}

function settledFlag() {
  let settled = false;
  void whenMermaidDiagramsSettled().then(() => {
    settled = true;
  });
  return () => settled;
}

const FLOWCHART = ["```mermaid", "graph TD", "  A --> B", "```"].join("\n");

beforeEach(() => {
  mermaidMock.initialize.mockReset();
  mermaidMock.render.mockReset();
  mermaidMock.render.mockImplementation(async (_id: string, text: string) => ({
    svg: `<svg data-testid="diagram"><text>${text.trim()}</text></svg>`,
  }));
  delete document.documentElement.dataset.theme;
});

afterEach(cleanup);

function renderBody(body: string, props: { findQuery?: string } = {}) {
  const findMatches = props.findQuery
    ? findLiteralMatches(body, props.findQuery)
    : undefined;
  return render(
    <MarkdownView
      body={body}
      documentPath="notes/diagram.md"
      findActiveIndex={findMatches ? 0 : null}
      findMatches={findMatches}
      mermaidErrorText="Diagram failed"
      root="/library"
    />,
  );
}

describe("MarkdownView Mermaid diagrams", () => {
  it("renders mermaid code blocks as strict, sanitized SVG", async () => {
    const { container } = renderBody(FLOWCHART);

    expect(await screen.findByTestId("diagram")).toBeTruthy();
    expect(mermaidMock.render).toHaveBeenCalledWith(
      expect.stringMatching(/^markdown-mermaid-\d+$/),
      "graph TD\n  A --> B\n",
    );
    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        securityLevel: "strict",
        startOnLoad: false,
        theme: "default",
      }),
    );
    expect(container.querySelector("pre")).toBeNull();
  });

  it("leaves other code blocks as code", () => {
    const { container } = renderBody("```ts\nconst a = 1;\n```");

    expect(container.querySelector("pre code.language-ts")).toBeTruthy();
    expect(mermaidMock.render).not.toHaveBeenCalled();
  });

  it("uses the dark Mermaid theme in the dark app theme", async () => {
    document.documentElement.dataset.theme = "dark";
    const { container } = renderBody(FLOWCHART);

    await screen.findByTestId("diagram");
    expect(mermaidMock.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ theme: "dark" }),
    );
    expect(
      container
        .querySelector(".markdown-mermaid")
        ?.getAttribute("data-mermaid-theme"),
    ).toBe("dark");
  });

  it("shows the source and an error note when rendering fails", async () => {
    mermaidMock.render.mockRejectedValue(new Error("Parse error"));
    const { container } = renderBody(FLOWCHART);

    expect((await screen.findByRole("note")).textContent).toBe(
      "Diagram failed",
    );
    expect(container.querySelector("pre code")?.textContent).toContain(
      "A --> B",
    );
  });

  it("passes the full source even when Find splits it into marks", async () => {
    renderBody(FLOWCHART, { findQuery: "A -->" });

    await waitFor(() =>
      expect(mermaidMock.render).toHaveBeenCalledWith(
        expect.any(String),
        "graph TD\n  A --> B\n",
      ),
    );
  });

  it("skips queued renders whose source changed before they ran", async () => {
    let finishFirst: (value: { svg: string }) => void = () => {};
    mermaidMock.render.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );
    const view = (text: string) => (
      <MarkdownView
        body={["```mermaid", text, "```"].join("\n")}
        documentPath="notes/diagram.md"
        mermaidErrorText="Diagram failed"
        root="/library"
      />
    );
    const { rerender } = render(view("graph TD\n  A --> B"));
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalledTimes(1));

    rerender(view("graph TD\n  A --> C"));
    rerender(view("graph TD\n  A --> D"));
    finishFirst({ svg: "<svg></svg>" });

    expect((await screen.findByTestId("diagram")).textContent).toContain(
      "A --> D",
    );
    expect(mermaidMock.render.mock.calls.map(([, text]) => text)).toEqual([
      "graph TD\n  A --> B\n",
      "graph TD\n  A --> D\n",
    ]);
  });

  it("waits to report settled until the first diagram is in the DOM", async () => {
    const finish = deferredRender();
    const { container } = renderBody(FLOWCHART);
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalledOnce());
    const isSettled = settledFlag();

    await Promise.resolve();
    expect(isSettled()).toBe(false);
    expect(container.querySelector("pre code")).not.toBeNull();

    finish('<svg data-testid="diagram"></svg>');
    await waitFor(() => expect(isSettled()).toBe(true));
    expect(container.querySelector("[data-testid='diagram']")).not.toBeNull();
  });

  it("marks a diagram from earlier inputs pending until the new render lands", async () => {
    const { container, rerender } = renderBody(FLOWCHART);
    await screen.findByTestId("diagram");
    const finish = deferredRender();

    document.documentElement.dataset.theme = "dark";
    rerender(
      <MarkdownView
        body={FLOWCHART.replace("A --> B", "A --> C")}
        documentPath="notes/diagram.md"
        mermaidErrorText="Diagram failed"
        root="/library"
      />,
    );
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalledTimes(2));
    const isSettled = settledFlag();
    const stale = container.querySelector<HTMLElement>(".markdown-mermaid");

    expect(stale?.dataset.mermaidPending).toBe("true");
    expect(stale?.dataset.mermaidTheme).toBe("default");
    await Promise.resolve();
    expect(isSettled()).toBe(false);

    finish('<svg data-testid="next"></svg>');
    await waitFor(() => expect(isSettled()).toBe(true));
    const fresh = container.querySelector<HTMLElement>(".markdown-mermaid");
    expect(fresh?.querySelector("[data-testid='next']")).not.toBeNull();
    expect(fresh?.dataset.mermaidPending).toBeUndefined();
    expect(fresh?.dataset.mermaidTheme).toBe("dark");
  });

  it("stops waiting for a stuck render after the timeout", async () => {
    deferredRender();
    renderBody(FLOWCHART);
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalledOnce());

    await expect(whenMermaidDiagramsSettled(10)).resolves.toBeUndefined();
  });
});
