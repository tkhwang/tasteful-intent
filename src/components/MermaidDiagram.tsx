import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

type Mermaid = typeof import("mermaid")["default"];
type MermaidTheme = "dark" | "default";

type RenderState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "error" };

type MermaidDiagramProps = {
  readonly errorText: string;
  /** The original code block, shown while loading and when rendering fails. */
  readonly fallback: ReactNode;
  readonly source: string;
};

// Mermaid is large, so it loads only when a document contains a diagram.
let mermaidPromise: Promise<Mermaid> | null = null;

function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import("mermaid").then(
    (module) => module.default,
    (cause: unknown) => {
      mermaidPromise = null;
      throw cause;
    },
  );
  return mermaidPromise;
}

// `initialize` is global, so each diagram's initialize + render pair runs in
// turn; otherwise a render could pick up another diagram's theme. A job whose
// diagram changed or unmounted while it waited is skipped, so fast edits keep
// only the in-flight render and the latest source instead of a backlog.
let renderQueue: Promise<unknown> = Promise.resolve();
let renderSequence = 0;

function renderMermaid(
  source: string,
  theme: MermaidTheme,
  signal: AbortSignal,
): Promise<string> {
  const run = async () => {
    signal.throwIfAborted();
    const mermaid = await loadMermaid();
    signal.throwIfAborted();
    mermaid.initialize({
      startOnLoad: false,
      // Strict sanitizes labels and disables click handlers, so a document
      // cannot run script through a diagram.
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme,
    });
    renderSequence += 1;
    const id = `markdown-mermaid-${renderSequence}`;
    try {
      const { svg } = await mermaid.render(id, source);
      return svg;
    } finally {
      // A failed render can leave its scratch container behind.
      document.getElementById(`d${id}`)?.remove();
      document.getElementById(id)?.remove();
    }
  };
  const result = renderQueue.then(run, run);
  renderQueue = result.catch(() => undefined);
  return result;
}

function subscribeToTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-theme"],
    attributes: true,
  });
  return () => observer.disconnect();
}

function readMermaidTheme(): MermaidTheme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "default";
}

export function MermaidDiagram({
  errorText,
  fallback,
  source,
}: MermaidDiagramProps) {
  const theme = useSyncExternalStore(
    subscribeToTheme,
    readMermaidTheme,
    () => "default" as const,
  );
  const [state, setState] = useState<RenderState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void renderMermaid(source, theme, controller.signal).then(
      (svg) => {
        if (!controller.signal.aborted) setState({ status: "ready", svg });
      },
      () => {
        if (!controller.signal.aborted) setState({ status: "error" });
      },
    );
    return () => controller.abort();
  }, [source, theme]);

  if (state.status === "ready") {
    return (
      <div
        className="markdown-mermaid"
        data-mermaid-theme={theme}
        // Mermaid output under securityLevel "strict" is DOMPurify-sanitized.
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized SVG
        dangerouslySetInnerHTML={{ __html: state.svg }}
      />
    );
  }

  return (
    <div className="markdown-mermaid-fallback">
      {fallback}
      {state.status === "error" ? (
        <p className="markdown-mermaid-error" role="note">
          {errorText}
        </p>
      ) : null}
    </div>
  );
}
