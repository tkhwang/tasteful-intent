import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

type Mermaid = typeof import("mermaid")["default"];
type MermaidTheme = "dark" | "default";

// Each result remembers the source and theme it was rendered from, so a
// result for earlier inputs is never mistaken for the current diagram.
type RenderState =
  | { readonly status: "loading" }
  | {
      readonly source: string;
      readonly status: "ready";
      readonly svg: string;
      readonly theme: MermaidTheme;
    }
  | {
      readonly source: string;
      readonly status: "error";
      readonly theme: MermaidTheme;
    };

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

// Diagrams whose shown output does not yet match their current source and
// theme. PDF export waits for this to empty so it never prints the loading
// fallback or a diagram from earlier inputs.
const pendingDiagrams = new Set<symbol>();
let settledWaiters: Array<() => void> = [];
const SETTLE_TIMEOUT_MS = 10_000;

function flushSettledWaiters() {
  if (pendingDiagrams.size > 0) return;
  const waiters = settledWaiters;
  settledWaiters = [];
  for (const resolve of waiters) resolve();
}

function markDiagramSettled(token: symbol) {
  // A diagram re-registers in the same commit when its inputs change again,
  // so re-check after the commit instead of resolving in between.
  if (pendingDiagrams.delete(token) && pendingDiagrams.size === 0) {
    queueMicrotask(flushSettledWaiters);
  }
}

/**
 * Resolves once every mounted Mermaid diagram shows output for its current
 * source and theme (a diagram or its error fallback), or after a timeout so
 * a stuck render cannot block export forever.
 */
export function whenMermaidDiagramsSettled(
  timeoutMs = SETTLE_TIMEOUT_MS,
): Promise<void> {
  if (pendingDiagrams.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      settledWaiters = settledWaiters.filter((waiter) => waiter !== done);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    settledWaiters.push(done);
  });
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
  const current =
    state.status !== "loading" &&
    state.source === source &&
    state.theme === theme;

  useEffect(() => {
    const controller = new AbortController();
    void renderMermaid(source, theme, controller.signal).then(
      (svg) => {
        if (!controller.signal.aborted) {
          setState({ source, status: "ready", svg, theme });
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setState({ source, status: "error", theme });
        }
      },
    );
    return () => controller.abort();
  }, [source, theme]);

  // Registered from an effect, so a diagram counts as settled only after its
  // current output is committed to the DOM that print reads.
  useEffect(() => {
    if (current) return;
    const token = Symbol("mermaid-diagram");
    pendingDiagrams.add(token);
    return () => markDiagramSettled(token);
  }, [current]);

  if (state.status === "ready") {
    // While a newer render is pending, keep the previous diagram on screen so
    // edits in Split do not flash the source; it is marked pending, carries the
    // theme it was drawn with, and export waits for the current render.
    return (
      <div
        className="markdown-mermaid"
        data-mermaid-pending={current ? undefined : true}
        data-mermaid-theme={state.theme}
        // Mermaid output under securityLevel "strict" is DOMPurify-sanitized.
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized SVG
        dangerouslySetInnerHTML={{ __html: state.svg }}
      />
    );
  }

  return (
    <div className="markdown-mermaid-fallback">
      {fallback}
      {state.status === "error" && current ? (
        <p className="markdown-mermaid-error" role="note">
          {errorText}
        </p>
      ) : null}
    </div>
  );
}
