import { JSON_SCHEMA, load } from "js-yaml";

export type LineEnding = "\n" | "\r\n";

/**
 * How a document looked on disk, so a save rewrites only what the app owns.
 *
 * - `app`: the frontmatter is exactly the app's `created`/`updated` pair in
 *   UTC. Saves refresh `updated` and keep the separator before the body.
 * - `external`: any other YAML mapping. The header is written back verbatim
 *   and its timestamps are never managed.
 * - `plain`: no frontmatter, or a `---` block that is not a YAML mapping.
 *   Saves write the body only.
 *
 * An external file whose frontmatter happens to match the app format exactly
 * is treated as `app`.
 */
export type MarkdownSource =
  | {
      readonly kind: "app";
      readonly lineEnding: LineEnding;
      readonly separator: string;
    }
  | {
      readonly kind: "external";
      readonly lineEnding: LineEnding;
      readonly header: string;
    }
  | { readonly kind: "plain"; readonly lineEnding: LineEnding };

export type MarkdownDocument = {
  readonly created: string;
  readonly updated: string;
  readonly body: string;
  /** Absent for a document the app is creating. */
  readonly source?: MarkdownSource;
};

// The separator is the closing line's ending plus at most one blank line, so
// any further leading blank lines stay in the editable body.
const FRONTMATTER_PATTERN =
  /^---\r?\n([\s\S]*?)\r?\n---([ \t]*(?:\r?\n|$)(?:\r?\n)?)([\s\S]*)$/;
const UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function parseMarkdown(
  content: string,
  fallbackTimestamp = new Date().toISOString(),
): MarkdownDocument {
  const lineEnding = detectLineEnding(content);
  const plain: MarkdownDocument = {
    created: fallbackTimestamp,
    updated: fallbackTimestamp,
    body: toLf(content, lineEnding),
    source: { kind: "plain", lineEnding },
  };

  const match = content.match(FRONTMATTER_PATTERN);
  if (!match) return plain;

  const yaml = match[1] ?? "";
  const separator = match[2] ?? "";
  const rawBody = match[3] ?? "";
  const parsed = loadYaml(yaml);
  if (!isRecord(parsed)) return plain;

  const body = toLf(rawBody, lineEnding);
  const created = utcOrNull(parsed.created);
  const updated = utcOrNull(parsed.updated);
  if (
    created &&
    updated &&
    yaml === `created: ${created}${lineEnding}updated: ${updated}`
  ) {
    return {
      created,
      updated,
      body,
      source: { kind: "app", lineEnding, separator },
    };
  }

  return {
    created: created ?? fallbackTimestamp,
    updated: updated ?? fallbackTimestamp,
    body,
    source: {
      kind: "external",
      lineEnding,
      header: content.slice(0, content.length - rawBody.length),
    },
  };
}

export function serializeMarkdown(document: MarkdownDocument): string {
  const { source } = document;
  if (!source) {
    assertUtcTimestamp(document.created);
    assertUtcTimestamp(document.updated);
    const body =
      document.body === "" || document.body.endsWith("\n")
        ? document.body
        : `${document.body}\n`;
    return `---\ncreated: ${document.created}\nupdated: ${document.updated}\n---\n\n${body}`;
  }

  const body = fromLf(document.body, source.lineEnding);
  switch (source.kind) {
    case "plain":
      return body;
    case "external":
      return joinHeader(source.header, body, source.lineEnding);
    case "app": {
      assertUtcTimestamp(document.created);
      assertUtcTimestamp(document.updated);
      const eol = source.lineEnding;
      return joinHeader(
        `---${eol}created: ${document.created}${eol}updated: ${document.updated}${eol}---${source.separator}`,
        body,
        eol,
      );
    }
  }
}

// A closing `---` at end of file has no line ending; body text added after it
// must start on its own line or the frontmatter stops being frontmatter.
function joinHeader(header: string, body: string, lineEnding: LineEnding) {
  return body === "" || header.endsWith("\n")
    ? `${header}${body}`
    : `${header}${lineEnding}${body}`;
}

export function withUpdatedBody(
  document: MarkdownDocument,
  body: string,
  timestamp = new Date().toISOString(),
): MarkdownDocument {
  const managesTimestamps = !document.source || document.source.kind === "app";
  return {
    created: document.created,
    updated: managesTimestamps ? timestamp : document.updated,
    body,
    source: document.source,
  };
}

export class MarkdownFormatError extends Error {
  readonly name = "MarkdownFormatError";
}

function loadYaml(yaml: string): unknown {
  try {
    return load(yaml, { schema: JSON_SCHEMA });
  } catch {
    return undefined;
  }
}

function utcOrNull(value: unknown): string | null {
  return typeof value === "string" && isUtcTimestamp(value) ? value : null;
}

function isUtcTimestamp(value: string): boolean {
  return UTC_ISO_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

function assertUtcTimestamp(value: string): void {
  if (!isUtcTimestamp(value)) {
    throw new MarkdownFormatError(
      "Frontmatter timestamps must use UTC ISO 8601",
    );
  }
}

function detectLineEnding(content: string): LineEnding {
  return content.match(/\r?\n/)?.[0] === "\r\n" ? "\r\n" : "\n";
}

// The editor hands bodies back with LF; CRLF files are converted on the way
// in and restored on the way out.
function toLf(text: string, lineEnding: LineEnding): string {
  return lineEnding === "\r\n" ? text.replace(/\r\n/g, "\n") : text;
}

function fromLf(text: string, lineEnding: LineEnding): string {
  return lineEnding === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
