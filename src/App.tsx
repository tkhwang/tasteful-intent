import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, confirm as showConfirmation } from "@tauri-apps/plugin-dialog";
import type { LucideIcon } from "lucide-react";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ChevronDown,
  ChevronUp,
  Columns2,
  Eye,
  FileDiff,
  FileDown,
  FilePenLine,
  FilePlusCorner,
  FoldVertical,
  ListFilter,
  PanelLeft,
  PencilLine,
  Plus,
  RefreshCw,
  Rows2,
  Rows3,
  Rows4,
  Settings,
  UnfoldVertical,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DocsRootSwitcher,
  type RootAvailability,
} from "@/components/DocsRootSwitcher";
import { DocumentDiffView } from "@/components/DocumentDiffView";
import { DocumentList } from "@/components/DocumentList";
import { FileExplorerTree } from "@/components/FileExplorerTree";
import { FolderTree } from "@/components/FolderTree";
import { MarkdownEditor, restoreFocus } from "@/components/MarkdownEditor";
import { MarkdownView } from "@/components/MarkdownView";
import { whenMermaidDiagramsSettled } from "@/components/MermaidDiagram";
import { MoveDialog } from "@/components/MoveDialog";
import { NameDialog } from "@/components/NameDialog";
import { OnboardingScreen } from "@/components/OnboardingScreen";
import { PrimitiveShowcase } from "@/components/PrimitiveShowcase";
import { SpaceSwitcher } from "@/components/SpaceSwitcher";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import { TabBar } from "@/components/TabBar";
import {
  runCloseBarrier,
  useLibraryWorkspace,
} from "@/hooks/useLibraryWorkspace";
import {
  suggestDocsFolderLabel,
  validateDocsFolderLabel,
} from "@/lib/docsFolderLabel";
import {
  createGitDocumentFilter,
  type GitFilter,
  type GitStatusPaths,
  matchNoDocument,
} from "@/lib/gitStatusFilter";
import { getMessages, I18nProvider, type Messages, useI18n } from "@/lib/i18n";
import { parseMarkdown } from "@/lib/markdown";
import {
  printDocument,
  readDocumentBaseline,
  readGitStatus,
  resolveLibraryRoot,
  scanDocsRoot,
} from "@/lib/native";
import { formatRootDisplay } from "@/lib/rootDisplay";
import { loadSettings, nextPaneLayout, saveSettings } from "@/lib/settings";
import { findLiteralMatches } from "@/lib/textSearch";
import {
  applyResolvedTheme,
  applySpacePalette,
  resolveTheme,
} from "@/lib/theme";
import type {
  DocsRootEntry,
  DocumentDensity,
  EditorMode,
  LayoutSettings,
  LibrarySnapshot,
  Space,
  TabSession,
} from "@/types/library";

type DialogKind =
  | "document"
  | "folder"
  | "rename-document"
  | "rename-folder"
  | null;

type MoveTarget = {
  readonly kind: "document" | "folder";
  readonly path: string;
};

type ModeControl = {
  readonly icon: LucideIcon;
  readonly next: EditorMode;
};

type DensityControl = {
  readonly icon: LucideIcon;
  readonly next: DocumentDensity;
};

type DiffViewControl = {
  readonly icon: LucideIcon;
  readonly next: DiffViewMode;
};

type GitFilterControl = {
  readonly icon: LucideIcon;
  readonly secondIcon?: LucideIcon;
  readonly next: GitFilter;
};

type SettingsUpdater = (current: LayoutSettings) => LayoutSettings;
type SettingsChange = (update: SettingsUpdater) => Promise<void>;

type DocsNavigationState = {
  readonly selectedFolder: string;
  readonly expandedPaths: ReadonlySet<string>;
  // The filter this root last applied; it trails the shared choice until the
  // root's git status confirms a work tree.
  readonly gitFilter: GitFilter;
  // A filtered tree starts fully expanded, so it tracks collapses instead.
  readonly filterCollapsedPaths: ReadonlySet<string>;
  readonly selectedFolderBeforeFilter: string;
};

type GitStatusState =
  | { readonly status: "checking" }
  | { readonly status: "unavailable" }
  | { readonly status: "available"; readonly paths: GitStatusPaths | null };

type DocsRuntimeState = {
  readonly navigation: Map<string, DocsNavigationState>;
  readonly availability: Map<string, RootAvailability>;
  readonly preflightSnapshots: Map<string, LibrarySnapshot>;
  // One git filter choice shared by every AI root.
  gitFilter: GitFilter;
};

/** Returns a root's navigation to `All`, restoring its pre-filter selection. */
function navigationWithoutGitFilter(
  navigation: DocsNavigationState,
): DocsNavigationState {
  return navigation.gitFilter === "all"
    ? navigation
    : {
        ...navigation,
        gitFilter: "all",
        selectedFolder: navigation.selectedFolderBeforeFilter,
      };
}

type DiffBaselineState =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly body: string; readonly path: string };

type DiffViewMode = "off" | "changes" | "full";

const MODE_CONTROLS = {
  edit: {
    icon: PencilLine,
    next: "view",
  },
  view: {
    icon: Eye,
    next: "split",
  },
  split: {
    icon: Columns2,
    next: "edit",
  },
} satisfies Record<EditorMode, ModeControl>;

const DENSITY_CONTROLS = {
  full: {
    icon: Rows4,
    next: "medium",
  },
  medium: {
    icon: Rows3,
    next: "simple",
  },
  simple: {
    icon: Rows2,
    next: "full",
  },
} satisfies Record<DocumentDensity, DensityControl>;

// Each mode carries its own icon: the three states are otherwise
// indistinguishable at a glance, since `changes` and `full` differ only in
// whether unchanged runs are folded away. Fold/unfold icons name that
// difference directly.
const DIFF_VIEW_CONTROLS = {
  off: { icon: FileDiff, next: "changes" },
  changes: { icon: FoldVertical, next: "full" },
  full: { icon: UnfoldVertical, next: "off" },
} satisfies Record<DiffViewMode, DiffViewControl>;

// `changed` sits right after `all` because reviewing modified and new
// documents together is the common case; it shows both bucket icons.
const GIT_FILTER_CONTROLS = {
  all: { icon: ListFilter, next: "changed" },
  changed: { icon: FilePenLine, secondIcon: FilePlusCorner, next: "modified" },
  modified: { icon: FilePenLine, next: "new" },
  new: { icon: FilePlusCorner, next: "all" },
} satisfies Record<GitFilter, GitFilterControl>;

type WindowFrameProps = {
  readonly children: ReactNode;
  readonly documentTitle?: string;
};

function WindowFrame({ children, documentTitle }: WindowFrameProps) {
  return (
    <div className="window-frame">
      <header className="window-titlebar" data-tauri-drag-region>
        <strong className="window-titlebar-service" data-tauri-drag-region>
          Tasteful Intent
        </strong>
        {documentTitle ? (
          <span className="window-titlebar-document" data-tauri-drag-region>
            {documentTitle}
          </span>
        ) : null}
      </header>
      <div className="window-content">{children}</div>
    </div>
  );
}

type DocumentFindBarProps = {
  readonly activeIndex: number;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly matches: number;
  readonly messages: Messages["app"];
  readonly onClose: () => void;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onQueryChange: (query: string) => void;
  readonly query: string;
};

function DocumentFindBar({
  activeIndex,
  inputRef,
  matches,
  messages,
  onClose,
  onMove,
  onQueryChange,
  query,
}: DocumentFindBarProps) {
  return (
    <form
      className="document-find-bar"
      onSubmit={(event) => event.preventDefault()}
    >
      <input
        aria-label={messages.findCurrentDocument}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "Enter") {
            event.preventDefault();
            onMove(event.shiftKey ? -1 : 1);
          }
        }}
        placeholder={messages.findPlaceholder}
        ref={inputRef}
        type="search"
        value={query}
      />
      <output aria-live="polite" className="document-find-status">
        {matches > 0 ? activeIndex + 1 : 0}/{matches}
      </output>
      <button
        aria-label={messages.findPrevious}
        className="icon-button"
        disabled={matches === 0}
        onClick={() => onMove(-1)}
        title={messages.findPrevious}
        type="button"
      >
        <ChevronUp aria-hidden="true" size={14} />
      </button>
      <button
        aria-label={messages.findNext}
        className="icon-button"
        disabled={matches === 0}
        onClick={() => onMove(1)}
        title={messages.findNext}
        type="button"
      >
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      <button
        aria-label={messages.closeFind}
        className="icon-button"
        onClick={onClose}
        title={messages.closeFind}
        type="button"
      >
        <X aria-hidden="true" size={14} />
      </button>
    </form>
  );
}

export function App() {
  if (new URLSearchParams(window.location.search).has("showcase")) {
    return <PrimitiveShowcase />;
  }

  return <RuntimeApp />;
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

function RuntimeApp() {
  const [settings, setSettings] = useState<LayoutSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const settingsRef = useRef<LayoutSettings | null>(null);
  const settingsWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const theme = settings?.theme ?? "light";
  const spacePalette = settings?.spacePalette ?? "classic";
  const language = settings?.language ?? "en";
  const writingFont = settings?.writingFont ?? "sans";

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyResolvedTheme(resolveTheme(theme, media.matches));
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    applySpacePalette(spacePalette);
  }, [spacePalette]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  useEffect(() => {
    document.documentElement.dataset.writingFont = writingFont;
  }, [writingFont]);

  useEffect(() => {
    loadSettings()
      .then((loaded) => {
        settingsRef.current = loaded;
        setSettings(loaded);
      })
      .catch((cause: unknown) => {
        setLoadError(
          cause instanceof Error
            ? cause.message
            : getMessages("en").app.loadError,
        );
      });
  }, []);

  const updateSettings = useCallback<SettingsChange>((update) => {
    const write = settingsWriteQueueRef.current.then(async () => {
      const current = settingsRef.current;
      if (!current) return;
      const next = update(current);
      if (Object.is(current, next)) return;
      await saveSettings(next);
      settingsRef.current = next;
      setSettings(next);
    });
    settingsWriteQueueRef.current = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }, []);

  return (
    <I18nProvider language={language}>
      <RuntimeContent
        loadError={loadError}
        onSettingsChange={updateSettings}
        settings={settings}
      />
    </I18nProvider>
  );
}

type RuntimeContentProps = {
  readonly loadError: string | null;
  readonly onSettingsChange: SettingsChange;
  readonly settings: LayoutSettings | null;
};

function RuntimeContent({
  loadError,
  onSettingsChange,
  settings,
}: RuntimeContentProps) {
  const messages = useI18n();
  const [documentSourceError, setDocumentSourceError] = useState<string | null>(
    null,
  );
  const docsRuntimeRef = useRef<DocsRuntimeState>({
    navigation: new Map(),
    availability: new Map(),
    preflightSnapshots: new Map(),
    gitFilter: "all",
  });

  if (loadError) {
    return (
      <WindowFrame>
        <FatalScreen message={loadError} />
      </WindowFrame>
    );
  }

  if (!settings) {
    return (
      <WindowFrame>
        <LoadingScreen />
      </WindowFrame>
    );
  }

  if (!settings.libraryRoot) {
    return (
      <WindowFrame>
        <OnboardingScreen
          language={settings.language}
          spacePalette={settings.spacePalette}
          onComplete={(libraryRoot) => {
            void onSettingsChange((current) => ({
              ...current,
              libraryRoot,
              activeSpace: "intent",
            }));
          }}
          onLanguageChange={(language) => {
            void onSettingsChange((current) => ({ ...current, language }));
          }}
          onSpacePaletteChange={(spacePalette) => {
            void onSettingsChange((current) => ({
              ...current,
              spacePalette,
            }));
          }}
          onThemeChange={(theme) => {
            void onSettingsChange((current) => ({ ...current, theme }));
          }}
          theme={settings.theme}
        />
      </WindowFrame>
    );
  }

  const root =
    settings.activeSpace === "intent"
      ? settings.libraryRoot
      : settings.docsRoot;

  if (!root) {
    const chooseDocsFolder = async () => {
      const selected = await chooseLibrary(messages.app.chooseDocsRoot);
      if (!selected) return;
      let resolvedRoot: string | undefined;
      try {
        const canonicalRoot = await resolveLibraryRoot(selected);
        resolvedRoot = canonicalRoot;
        const snapshot = await scanDocsRoot(canonicalRoot);
        docsRuntimeRef.current.preflightSnapshots.set(canonicalRoot, snapshot);
        docsRuntimeRef.current.availability.set(canonicalRoot, "available");
        await onSettingsChange((current) => ({
          ...current,
          docsRoots: current.docsRoots.some(
            ({ root: existingRoot }) => existingRoot === canonicalRoot,
          )
            ? current.docsRoots
            : [...current.docsRoots, { root: canonicalRoot, label: null }],
          docsRoot: canonicalRoot,
          tabSessions: {
            ...current.tabSessions,
            docs: {
              ...current.tabSessions.docs,
              [canonicalRoot]: current.tabSessions.docs[canonicalRoot] ?? {
                paths: [],
                activePath: null,
              },
            },
          },
        }));
        setDocumentSourceError(null);
      } catch (cause) {
        if (resolvedRoot) {
          docsRuntimeRef.current.preflightSnapshots.delete(resolvedRoot);
          docsRuntimeRef.current.availability.delete(resolvedRoot);
        }
        setDocumentSourceError(messageFromUnknown(cause));
      }
    };
    return (
      <WindowFrame>
        <DocsWelcomeScreen
          errorMessage={documentSourceError}
          onChoose={chooseDocsFolder}
          onClearError={() => setDocumentSourceError(null)}
          onSpaceChange={async (space) => {
            await onSettingsChange((current) => ({
              ...current,
              activeSpace: space,
            }));
          }}
        />
      </WindowFrame>
    );
  }

  return (
    <LibraryApp
      docsRuntime={docsRuntimeRef.current}
      key={`${settings.activeSpace}:${root}`}
      onSettingsChange={onSettingsChange}
      root={root}
      settings={settings}
    />
  );
}

type FatalScreenProps = {
  readonly message: string;
};

function FatalScreen({ message }: FatalScreenProps) {
  return (
    <main className="center-screen" role="alert">
      <p>{message}</p>
    </main>
  );
}

function LoadingScreen() {
  const messages = useI18n();
  return (
    <main className="center-screen">
      <p>{messages.app.loading}</p>
    </main>
  );
}

type DocsWelcomeScreenProps = {
  readonly errorMessage: string | null;
  readonly onClearError: () => void;
  readonly onChoose: () => Promise<void>;
  readonly onSpaceChange: (space: Space) => Promise<void>;
};

function DocsWelcomeScreen({
  errorMessage,
  onClearError,
  onChoose,
  onSpaceChange,
}: DocsWelcomeScreenProps) {
  const messages = useI18n();
  return (
    <main className="docs-welcome-screen" data-space="docs">
      <div className="welcome-switcher">
        <SpaceSwitcher activeSpace="docs" onChange={onSpaceChange} />
      </div>
      <div className="docs-welcome-copy">
        <p className="eyebrow">{messages.app.docsEyebrow}</p>
        <h1>{messages.app.docsTitle}</h1>
        {messages.app.docsBody ? <p>{messages.app.docsBody}</p> : null}
        {errorMessage ? (
          <div className="inline-notice" role="alert">
            <span>{errorMessage}</span>
            <button
              aria-label={messages.app.closeError}
              className="icon-button"
              onClick={onClearError}
              type="button"
            >
              <X aria-hidden="true" size={14} />
            </button>
          </div>
        ) : null}
        <button
          className="primary-button welcome-action"
          onClick={() => void onChoose()}
          type="button"
        >
          {messages.app.chooseDocsRoot}
        </button>
      </div>
    </main>
  );
}

type LibraryAppProps = {
  readonly root: string;
  readonly settings: LayoutSettings;
  readonly onSettingsChange: SettingsChange;
  readonly docsRuntime: DocsRuntimeState;
};

function LibraryApp({
  root,
  settings,
  onSettingsChange,
  docsRuntime,
}: LibraryAppProps) {
  const messages = useI18n();
  const rootName = formatRootDisplay(root).leaf;
  const defaultMode = settings.activeSpace === "docs" ? "view" : "edit";
  const activeSpace = settings.activeSpace;
  const aiMode = activeSpace === "docs";
  const rootEntry = settings.docsRoots.find(
    ({ root: entryRoot }) => entryRoot === root,
  );
  const [initialNavigation] = useState<DocsNavigationState>(
    () =>
      docsRuntime.navigation.get(root) ?? {
        selectedFolder: "",
        expandedPaths: new Set<string>(),
        gitFilter: "all",
        filterCollapsedPaths: new Set<string>(),
        selectedFolderBeforeFilter: "",
      },
  );
  const [initialSnapshot] = useState(() =>
    docsRuntime.preflightSnapshots.get(root),
  );
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(
    initialNavigation.expandedPaths,
  );
  const updateNavigation = useCallback(
    (partial: Partial<DocsNavigationState>) => {
      const previous = docsRuntime.navigation.get(root) ?? initialNavigation;
      docsRuntime.navigation.set(root, { ...previous, ...partial });
    },
    [docsRuntime, initialNavigation, root],
  );
  // The button shows the shared choice; `gitFilter` is what this root applies,
  // which stays `All` while the root has no git work tree.
  const [sharedGitFilter, setSharedGitFilter] = useState<GitFilter>(
    docsRuntime.gitFilter,
  );
  const [gitFilter, setGitFilter] = useState<GitFilter>(
    initialNavigation.gitFilter,
  );
  const gitFilterPendingRef = useRef(false);
  const [filterCollapsedPaths, setFilterCollapsedPaths] = useState<
    ReadonlySet<string>
  >(initialNavigation.filterCollapsedPaths);
  const [gitStatus, setGitStatus] = useState<GitStatusState>({
    status: "checking",
  });
  const gitStatusRequestRef = useRef(0);
  const loadGitStatus = useCallback(
    async (includePaths: boolean): Promise<GitStatusState> => {
      const request = gitStatusRequestRef.current + 1;
      gitStatusRequestRef.current = request;
      let next: GitStatusState;
      try {
        const payload = await readGitStatus(root, includePaths);
        next =
          payload.status === "available"
            ? {
                status: "available",
                paths: includePaths
                  ? {
                      modifiedPaths: payload.modifiedPaths,
                      newPaths: payload.newPaths,
                    }
                  : null,
              }
            : { status: "unavailable" };
      } catch {
        next = { status: "unavailable" };
      }
      if (request === gitStatusRequestRef.current) setGitStatus(next);
      return next;
    },
    [root],
  );
  // Git status is read alongside every AI scan (Refresh, root activation,
  // post-mutation rescans) and never after saves. `All` only needs to know
  // whether a work tree exists, so it skips the path list.
  const scanDocsRootWithGitStatus = useCallback(
    async (target: string) => {
      const [snapshot] = await Promise.all([
        scanDocsRoot(target),
        loadGitStatus(docsRuntime.gitFilter !== "all"),
      ]);
      return snapshot;
    },
    [docsRuntime, loadGitStatus],
  );
  const documentFilter = useMemo(() => {
    if (!aiMode || gitFilter === "all") return null;
    if (gitStatus.status !== "available" || !gitStatus.paths) {
      return matchNoDocument;
    }
    return createGitDocumentFilter(gitStatus.paths, gitFilter);
  }, [aiMode, gitFilter, gitStatus]);
  const persistTabSession = useCallback(
    (session: TabSession) => {
      void onSettingsChange((current) => {
        const previous =
          activeSpace === "intent"
            ? current.tabSessions.intent
            : (current.tabSessions.docs[root] ?? {
                paths: [],
                activePath: null,
              });
        if (sameSession(previous, session)) return current;
        return {
          ...current,
          tabSessions: {
            ...current.tabSessions,
            ...(activeSpace === "intent"
              ? { intent: session }
              : {
                  docs: {
                    ...current.tabSessions.docs,
                    [root]: session,
                  },
                }),
          },
        };
      });
    },
    [activeSpace, onSettingsChange, root],
  );
  const workspace = useLibraryWorkspace(root, {
    defaultMode,
    documentFilter,
    initialSession:
      activeSpace === "intent"
        ? settings.tabSessions.intent
        : (settings.tabSessions.docs[root] ?? {
            paths: [],
            activePath: null,
          }),
    initialSnapshot: aiMode ? initialSnapshot : undefined,
    initialSelectedFolder: aiMode
      ? initialNavigation.selectedFolder
      : undefined,
    onSelectedFolderChange: aiMode
      ? (selectedFolder) => updateNavigation({ selectedFolder })
      : undefined,
    onSessionChange: persistTabSession,
    scan: aiMode ? scanDocsRootWithGitStatus : undefined,
    syncFolderToActiveDocument: aiMode,
  });
  useEffect(() => {
    if (
      initialSnapshot &&
      docsRuntime.preflightSnapshots.get(root) === initialSnapshot
    ) {
      docsRuntime.preflightSnapshots.delete(root);
    }
  }, [docsRuntime, initialSnapshot, root]);
  // A preflight snapshot skips the workspace's first scan, so read git status
  // here instead.
  useEffect(() => {
    if (aiMode && initialSnapshot) {
      void loadGitStatus(docsRuntime.gitFilter !== "all");
    }
  }, [aiMode, docsRuntime, initialSnapshot, loadGitStatus]);
  const setSelectedFolder = workspace.setSelectedFolder;
  const allFolders = workspace.snapshot.folders;
  const selectedFolder = workspace.selectedFolder;
  const applyGitFilter = useCallback(
    (next: GitFilter) => {
      if (next === gitFilter) return;
      setGitFilter(next);
      if (next === "all") {
        const navigation = navigationWithoutGitFilter(
          docsRuntime.navigation.get(root) ?? initialNavigation,
        );
        docsRuntime.navigation.set(root, navigation);
        const restored = navigation.selectedFolder;
        setSelectedFolder(
          restored === "" ||
            allFolders.some((folder) => folder.path === restored)
            ? restored
            : "",
        );
        return;
      }
      if (gitFilter === "all") {
        updateNavigation({ selectedFolderBeforeFilter: selectedFolder });
      }
      setFilterCollapsedPaths(new Set());
      updateNavigation({ gitFilter: next, filterCollapsedPaths: new Set() });
    },
    [
      allFolders,
      docsRuntime,
      gitFilter,
      initialNavigation,
      root,
      selectedFolder,
      setSelectedFolder,
      updateNavigation,
    ],
  );
  const cycleGitFilter = async () => {
    if (gitFilterPendingRef.current) return;
    const next = GIT_FILTER_CONTROLS[sharedGitFilter].next;
    if (sharedGitFilter === "all") {
      gitFilterPendingRef.current = true;
      try {
        if ((await loadGitStatus(true)).status !== "available") return;
      } finally {
        gitFilterPendingRef.current = false;
      }
    }
    if (next === "all") {
      // Inactive roots are not mounted, so return them to `All` here and let
      // each restore its own pre-filter selection on its next activation.
      for (const [path, navigation] of docsRuntime.navigation) {
        docsRuntime.navigation.set(
          path,
          navigationWithoutGitFilter(navigation),
        );
      }
    }
    docsRuntime.gitFilter = next;
    setSharedGitFilter(next);
    applyGitFilter(next);
  };
  // Follows the shared choice once this root's git status is known; a root
  // without a work tree shows everything but leaves the shared choice alone.
  useEffect(() => {
    if (!aiMode || gitStatus.status === "checking") return;
    if (gitStatus.status === "unavailable" || sharedGitFilter === "all") {
      applyGitFilter("all");
    } else if (!gitStatus.paths) {
      // A concurrent `All` scan can land after the filter turned on.
      void loadGitStatus(true);
    } else {
      applyGitFilter(sharedGitFilter);
    }
  }, [aiMode, applyGitFilter, gitStatus, loadGitStatus, sharedGitFilter]);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [diffBaseline, setDiffBaseline] = useState<DiffBaselineState>({
    status: "loading",
  });
  const [diffView, setDiffView] = useState<DiffViewMode>("off");
  const activeDocumentPath = workspace.activeDocument?.path ?? null;
  const activeDocumentRoot = workspace.activeDocument?.root ?? null;

  useEffect(() => {
    setDiffView("off");
    if (!aiMode || !activeDocumentPath || !activeDocumentRoot) {
      setDiffBaseline({ status: "unavailable" });
      return;
    }
    let cancelled = false;
    setDiffBaseline({ status: "loading" });
    void readDocumentBaseline(activeDocumentRoot, activeDocumentPath)
      .then((payload) => {
        if (cancelled) return;
        if (payload.status === "unavailable") {
          setDiffBaseline({ status: "unavailable" });
          return;
        }
        const content =
          payload.status === "baseline" ? (payload.content ?? "") : "";
        setDiffBaseline({
          body: toBaselineBody(content),
          path: activeDocumentPath,
          status: "ready",
        });
      })
      .catch(() => {
        if (!cancelled) setDiffBaseline({ status: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
  }, [activeDocumentPath, activeDocumentRoot, aiMode]);
  const [labelTarget, setLabelTarget] = useState<DocsRootEntry | null>(null);
  const [dialogTargetPath, setDialogTargetPath] = useState<string | null>(null);
  const [documentSourceError, setDocumentSourceError] = useState<string | null>(
    null,
  );
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findActiveResult, setFindActiveResult] = useState(0);
  const actionOriginRef = useRef<HTMLElement | null>(null);
  const settingsOriginRef = useRef<HTMLButtonElement | null>(null);
  const findOriginRef = useRef<HTMLElement | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const compactNavigation = useMediaQuery("(max-width: 900px)");
  const findMatches = useMemo(
    () => findLiteralMatches(workspace.activeDocument?.body ?? "", findQuery),
    [findQuery, workspace.activeDocument?.body],
  );
  const normalizedFindIndex =
    findMatches.length > 0
      ? ((findActiveResult % findMatches.length) + findMatches.length) %
        findMatches.length
      : 0;
  const folderVisible =
    settings.listPaneOpen && settings.folderPaneOpen && !compactNavigation;
  const effectivePaneLayout = {
    folderPaneOpen: folderVisible,
    listPaneOpen: settings.listPaneOpen,
  };
  const layoutControl = !settings.listPaneOpen
    ? {
        label: messages.app.layoutFocus,
        state: "focus",
      }
    : folderVisible
      ? {
          label: messages.app.layoutFull,
          state: "full",
        }
      : {
          label: messages.app.layoutCompact,
          state: "compact",
        };
  const modeLabels = {
    edit: messages.app.modeEdit,
    view: messages.app.modeView,
    split: messages.app.modeSplit,
  } satisfies Record<EditorMode, string>;
  const modeControl = workspace.activeDocument
    ? {
        ...MODE_CONTROLS[workspace.activeDocument.mode],
        label: modeLabels[workspace.activeDocument.mode],
      }
    : null;
  const ModeIcon = modeControl?.icon ?? PencilLine;
  // Guards against a stale-frame mismatch: the reset lives in an effect (it
  // must run after commit, since it depends on the fetch it kicks off), so a
  // render can commit with the previous document's `diffBaseline` still in
  // state while `workspace.activeDocument` already points at the new one.
  // Requiring the baseline's own `path` to match the active document keeps
  // the toggle and the diff surface a strict subset of "baseline matches the
  // document on screen" — neither can render a mismatched pair.
  const diffBaselineMatchesActiveDocument =
    diffBaseline.status === "ready" && diffBaseline.path === activeDocumentPath;
  const diffActive =
    aiMode &&
    diffView !== "off" &&
    diffBaselineMatchesActiveDocument &&
    workspace.activeDocument?.mode === "view";
  const diffViewLabels = {
    off: messages.app.diffShow,
    changes: messages.app.diffChanges,
    full: messages.app.diffFull,
  } satisfies Record<DiffViewMode, string>;
  const DiffViewIcon = DIFF_VIEW_CONTROLS[diffView].icon;
  const gitFilterLabels = {
    all: messages.app.gitFilterAll,
    changed: messages.app.gitFilterChanged,
    modified: messages.app.gitFilterModified,
    new: messages.app.gitFilterNew,
  } satisfies Record<GitFilter, string>;
  const gitFilterControl: GitFilterControl =
    GIT_FILTER_CONTROLS[sharedGitFilter];
  const GitFilterIcon = gitFilterControl.icon;
  const GitFilterSecondIcon = gitFilterControl.secondIcon;
  const gitFilterVisible =
    aiMode && (gitStatus.status === "available" || gitFilter !== "all");
  const visibleDocumentCount = workspace.visibleDocuments.length;
  const filteredCountLabels = {
    changed: messages.app.changedNotes,
    modified: messages.app.modifiedNotes,
    new: messages.app.newNotes,
  } satisfies Record<Exclude<GitFilter, "all">, (count: number) => string>;
  const filteredEmptyMessages = {
    changed: messages.list.emptyChanged,
    modified: messages.list.emptyModified,
    new: messages.list.emptyNew,
  } satisfies Record<Exclude<GitFilter, "all">, string>;
  const documentCountLabel =
    documentFilter && gitFilter !== "all"
      ? filteredCountLabels[gitFilter](visibleDocumentCount)
      : messages.app.notes(visibleDocumentCount);
  const explorerFolders = workspace.explorerSnapshot.folders;
  const explorerExpandedPaths = useMemo<ReadonlySet<string>>(
    () =>
      documentFilter
        ? new Set(
            explorerFolders
              .map((folder) => folder.path)
              .filter((path) => !filterCollapsedPaths.has(path)),
          )
        : expandedPaths,
    [documentFilter, expandedPaths, explorerFolders, filterCollapsedPaths],
  );
  const densityLabels = {
    full: messages.app.densityFull,
    medium: messages.app.densityMedium,
    simple: messages.app.densitySimple,
  } satisfies Record<DocumentDensity, string>;
  const densityControl = DENSITY_CONTROLS[settings.documentDensity];
  const DensityIcon = densityControl.icon;
  const createDocumentLabel =
    settings.activeSpace === "intent"
      ? messages.app.newIntent
      : messages.app.newDocument;
  const createFolderLabel =
    settings.activeSpace === "intent"
      ? messages.app.newFolder
      : messages.app.newCollection;
  const createDocumentFieldLabel =
    settings.activeSpace === "intent"
      ? messages.dialogs.intentName
      : messages.dialogs.documentName;
  const createFolderFieldLabel =
    settings.activeSpace === "intent"
      ? messages.dialogs.folderName
      : messages.dialogs.collectionName;
  const documentCollator = useMemo(
    () =>
      new Intl.Collator(messages.locale, {
        numeric: true,
        sensitivity: "base",
      }),
    [messages.locale],
  );
  const sortedDocuments = useMemo(() => {
    if (settings.documentSort === "updated") {
      return workspace.visibleDocuments;
    }
    return [...workspace.visibleDocuments].sort((left, right) => {
      const titleOrder = documentCollator.compare(left.title, right.title);
      return titleOrder || documentCollator.compare(left.path, right.path);
    });
  }, [documentCollator, settings.documentSort, workspace.visibleDocuments]);
  const [, setAvailabilityVersion] = useState(0);
  const startupRecoveryAttemptedRef = useRef(false);
  const workspaceErrorMessage =
    aiMode && workspace.rootUnavailable
      ? messages.docsRoots.unavailable
      : workspace.errorMessage;

  const updateLayout = useCallback(
    (partial: Partial<LayoutSettings>) => {
      void onSettingsChange((current) => ({ ...current, ...partial }));
    },
    [onSettingsChange],
  );

  const markAvailability = useCallback(
    (targetRoot: string, next: RootAvailability) => {
      docsRuntime.availability.set(targetRoot, next);
      setAvailabilityVersion((version) => version + 1);
    },
    [docsRuntime],
  );

  const preflightRoot = async (
    targetRoot: string,
  ): Promise<LibrarySnapshot | null> => {
    try {
      const snapshot = await scanDocsRoot(targetRoot);
      docsRuntime.preflightSnapshots.set(targetRoot, snapshot);
      markAvailability(targetRoot, "available");
      setDocumentSourceError(null);
      return snapshot;
    } catch (cause) {
      markAvailability(targetRoot, "unavailable");
      setDocumentSourceError(messageFromUnknown(cause));
      return null;
    }
  };

  const activateRoot = async (
    targetRoot: string,
    refreshTarget = false,
  ): Promise<boolean> => {
    if (targetRoot === root && !refreshTarget) return true;
    if (!(await workspace.persistAllOpenDocuments())) return false;
    if (targetRoot === root) {
      const snapshot = await workspace.refresh();
      if (!snapshot) {
        markAvailability(targetRoot, "unavailable");
        return false;
      }
      markAvailability(targetRoot, "available");
      return true;
    }
    if (!(await preflightRoot(targetRoot))) return false;
    try {
      await onSettingsChange((current) => ({
        ...current,
        docsRoot: targetRoot,
      }));
      return true;
    } catch (cause) {
      docsRuntime.preflightSnapshots.delete(targetRoot);
      setDocumentSourceError(messageFromUnknown(cause));
      return false;
    }
  };

  const openDocsFolder = async (): Promise<void> => {
    const selected = await chooseLibrary(messages.app.chooseDocsRoot);
    if (!selected) return;
    try {
      const canonicalRoot = await resolveLibraryRoot(selected);
      if (
        settings.docsRoots.some(
          ({ root: existingRoot }) => existingRoot === canonicalRoot,
        )
      ) {
        await activateRoot(canonicalRoot);
        return;
      }
      if (!(await workspace.persistAllOpenDocuments())) return;
      if (!(await preflightRoot(canonicalRoot))) return;
      try {
        await onSettingsChange((current) => ({
          ...current,
          docsRoots: [
            ...current.docsRoots,
            { root: canonicalRoot, label: null },
          ],
          docsRoot: canonicalRoot,
          tabSessions: {
            ...current.tabSessions,
            docs: {
              ...current.tabSessions.docs,
              [canonicalRoot]: { paths: [], activePath: null },
            },
          },
        }));
      } catch (cause) {
        docsRuntime.preflightSnapshots.delete(canonicalRoot);
        setDocumentSourceError(messageFromUnknown(cause));
      }
    } catch (cause) {
      setDocumentSourceError(messageFromUnknown(cause));
    }
  };

  const closeDocsRoot = async (removedRoot: string): Promise<boolean> => {
    if (removedRoot === root && !(await workspace.persistAllOpenDocuments())) {
      return false;
    }
    try {
      await onSettingsChange((current) => {
        const removedIndex = current.docsRoots.findIndex(
          ({ root: entryRoot }) => entryRoot === removedRoot,
        );
        if (removedIndex < 0) return current;
        const docsRoots = current.docsRoots.filter(
          ({ root: entryRoot }) => entryRoot !== removedRoot,
        );
        const docs = Object.fromEntries(
          Object.entries(current.tabSessions.docs).filter(
            ([sessionRoot]) => sessionRoot !== removedRoot,
          ),
        );
        const fallback =
          current.docsRoots[removedIndex + 1] ??
          current.docsRoots[removedIndex - 1] ??
          null;
        return {
          ...current,
          docsRoots,
          docsRoot:
            current.docsRoot === removedRoot
              ? (fallback?.root ?? null)
              : current.docsRoot,
          tabSessions: { ...current.tabSessions, docs },
        };
      });
      docsRuntime.availability.delete(removedRoot);
      docsRuntime.navigation.delete(removedRoot);
      docsRuntime.preflightSnapshots.delete(removedRoot);
      return true;
    } catch (cause) {
      setDocumentSourceError(messageFromUnknown(cause));
      return false;
    }
  };

  const beginPin = (targetRoot: string, opener: HTMLElement) => {
    actionOriginRef.current = opener;
    setLabelTarget({
      root: targetRoot,
      label: suggestDocsFolderLabel(targetRoot),
    });
  };

  const beginEditLabel = (targetRoot: string, opener: HTMLElement) => {
    const entry = settings.docsRoots.find(
      ({ root: entryRoot }) => entryRoot === targetRoot,
    );
    if (!entry?.label) return;
    actionOriginRef.current = opener;
    setLabelTarget(entry);
  };

  const savePinnedLabel = async (label: string): Promise<void> => {
    if (!labelTarget) return;
    try {
      await onSettingsChange((current) => {
        const target = current.docsRoots.find(
          ({ root: entryRoot }) => entryRoot === labelTarget.root,
        );
        if (!target) return current;
        if (target.label !== null) {
          return {
            ...current,
            docsRoots: current.docsRoots.map((entry) =>
              entry.root === labelTarget.root ? { ...entry, label } : entry,
            ),
          };
        }
        const remaining = current.docsRoots.filter(
          ({ root: entryRoot }) => entryRoot !== labelTarget.root,
        );
        const pinned = remaining.filter((entry) => entry.label !== null);
        const unpinned = remaining.filter((entry) => entry.label === null);
        return {
          ...current,
          docsRoots: [
            ...pinned,
            { root: labelTarget.root, label },
            ...unpinned,
          ],
        };
      });
      setLabelTarget(null);
      restoreActionFocus(labelTarget.root);
    } catch (cause) {
      setDocumentSourceError(messageFromUnknown(cause));
    }
  };

  const unpinRoot = (targetRoot: string): void => {
    void onSettingsChange((current) => {
      const target = current.docsRoots.find(
        ({ root: entryRoot }) => entryRoot === targetRoot,
      );
      if (!target || target.label === null) return current;
      const remaining = current.docsRoots.filter(
        ({ root: entryRoot }) => entryRoot !== targetRoot,
      );
      const pinned = remaining.filter((entry) => entry.label !== null);
      const unpinned = remaining.filter((entry) => entry.label === null);
      return {
        ...current,
        docsRoots: [...pinned, { root: targetRoot, label: null }, ...unpinned],
      };
    }).catch((cause: unknown) => {
      setDocumentSourceError(messageFromUnknown(cause));
    });
  };

  useEffect(() => {
    if (!aiMode) return;
    if (!workspace.rootUnavailable) {
      markAvailability(root, "available");
      return;
    }
    if (initialSnapshot && docsRuntime.availability.get(root) === "available") {
      return;
    }
    markAvailability(root, "unavailable");
    if (startupRecoveryAttemptedRef.current) return;
    startupRecoveryAttemptedRef.current = true;
    let cancelled = false;
    void (async () => {
      for (const entry of settings.docsRoots) {
        if (entry.root === root) continue;
        try {
          const snapshot = await scanDocsRoot(entry.root);
          if (cancelled) return;
          docsRuntime.preflightSnapshots.set(entry.root, snapshot);
          markAvailability(entry.root, "available");
          await onSettingsChange((current) => ({
            ...current,
            docsRoot: entry.root,
          }));
          return;
        } catch {
          if (!cancelled) markAvailability(entry.root, "unavailable");
        }
      }
    })().catch((cause: unknown) => {
      if (!cancelled) setDocumentSourceError(messageFromUnknown(cause));
    });
    return () => {
      cancelled = true;
    };
  }, [
    aiMode,
    docsRuntime,
    initialSnapshot,
    markAvailability,
    onSettingsChange,
    root,
    settings.docsRoots,
    workspace.rootUnavailable,
  ]);

  const toggleExpandedFolder = (path: string) => {
    if (documentFilter) {
      const next = new Set(filterCollapsedPaths);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      updateNavigation({ filterCollapsedPaths: next });
      setFilterCollapsedPaths(next);
      return;
    }
    const next = new Set(expandedPaths);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    updateNavigation({ expandedPaths: next });
    setExpandedPaths(next);
  };

  const docsSourceCard = aiMode ? (
    <DocsRootSwitcher
      activeRoot={root}
      availability={docsRuntime.availability}
      onClose={closeDocsRoot}
      onEditLabel={beginEditLabel}
      onOpenFolder={() => void openDocsFolder()}
      onPin={beginPin}
      onRefresh={(targetRoot) => activateRoot(targetRoot, true)}
      onSelect={activateRoot}
      onUnpin={unpinRoot}
      roots={settings.docsRoots}
    />
  ) : null;

  const openDocumentFind = useCallback(() => {
    if (!workspace.activeDocument) return;
    // `MarkdownView` is the only surface that highlights and scrolls to find
    // results, and the diff surface hides it behind `print-only`. Leaving diff
    // on would show a match count with nothing to navigate to, so Find takes
    // the surface back.
    setDiffView("off");
    if (!findOpen && document.activeElement instanceof HTMLElement) {
      findOriginRef.current = document.activeElement;
    }
    setFindOpen(true);
    if (findInputRef.current) {
      findInputRef.current.focus();
      findInputRef.current.select();
    }
  }, [findOpen, workspace.activeDocument]);

  const closeDocumentFind = useCallback(() => {
    setFindOpen(false);
    queueMicrotask(() => {
      if (findOriginRef.current) restoreFocus(findOriginRef.current);
    });
  }, []);

  const moveDocumentFind = useCallback(
    (direction: -1 | 1) => {
      if (findMatches.length === 0) return;
      setFindActiveResult(normalizedFindIndex + direction);
    },
    [findMatches.length, normalizedFindIndex],
  );

  useEffect(() => {
    if (!findOpen) return;
    findInputRef.current?.focus();
    findInputRef.current?.select();
  }, [findOpen]);

  useEffect(() => {
    if (workspace.activeDocument) setFindActiveResult(0);
  }, [workspace.activeDocument]);

  useEffect(() => {
    if (!workspace.activeDocument) setFindOpen(false);
  }, [workspace.activeDocument]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLocaleLowerCase() === "f"
      ) {
        if (
          workspace.activeDocument &&
          !settingsOpen &&
          dialog === null &&
          moveTarget === null
        ) {
          event.preventDefault();
          openDocumentFind();
        }
        return;
      }
      if (!event.metaKey || event.shiftKey || event.altKey || event.ctrlKey)
        return;
      if (event.key === "1") {
        event.preventDefault();
        if (settings.listPaneOpen && !compactNavigation) {
          updateLayout({ folderPaneOpen: !settings.folderPaneOpen });
        }
      }
      if (event.key === "2") {
        event.preventDefault();
        updateLayout({ listPaneOpen: !settings.listPaneOpen });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    dialog,
    compactNavigation,
    moveTarget,
    openDocumentFind,
    settings.folderPaneOpen,
    settings.listPaneOpen,
    settingsOpen,
    updateLayout,
    workspace.activeDocument,
  ]);

  const folderOptions = useMemo(
    () => [{ path: "", name: rootName }, ...workspace.snapshot.folders],
    [rootName, workspace.snapshot.folders],
  );

  const moveDestinations = useMemo(() => {
    if (!moveTarget) return [];
    if (moveTarget.kind === "document") {
      const currentParent = parentPath(moveTarget.path);
      return folderOptions.filter((folder) => folder.path !== currentParent);
    }
    return folderOptions.filter(
      (folder) =>
        folder.path !== parentPath(moveTarget.path) &&
        folder.path !== moveTarget.path &&
        !folder.path.startsWith(`${moveTarget.path}/`),
    );
  }, [folderOptions, moveTarget]);

  const restoreActionFocus = useCallback((fallbackRoot?: string) => {
    const origin = actionOriginRef.current;
    actionOriginRef.current = null;
    window.requestAnimationFrame(() => {
      if (origin?.isConnected) {
        origin.focus();
        return;
      }
      if (!fallbackRoot) return;
      const rootControl = Array.from(
        document.querySelectorAll<HTMLElement>(".docs-root-path-row"),
      ).find((element) => element.dataset.root === fallbackRoot);
      rootControl
        ?.querySelector<HTMLButtonElement>(".docs-root-actions")
        ?.focus();
    });
  }, []);

  const closeActionDialog = useCallback(() => {
    setDialog(null);
    setDialogTargetPath(null);
    setMoveTarget(null);
    restoreActionFocus();
  }, [restoreActionFocus]);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    const origin = settingsOriginRef.current;
    settingsOriginRef.current = null;
    window.requestAnimationFrame(() => {
      if (origin?.isConnected) origin.focus();
    });
  }, []);

  const openSettings = (origin: HTMLButtonElement) => {
    settingsOriginRef.current = origin;
    setSettingsOpen(true);
  };

  const handleRootChange = async () => {
    if (!(await workspace.persistAllOpenDocuments())) return;
    const nextRoot = await chooseLibrary(messages.app.chooseIntentRoot);
    if (!nextRoot) return;
    await onSettingsChange((current) => ({
      ...current,
      libraryRoot: nextRoot,
    }));
  };

  const selectTab = async (identity: string) => {
    workspace.setActiveDocument(identity);
  };

  const closeTab = async (identity: string) => {
    await workspace.closeDocument(identity);
  };

  const closeTabs = async (identities: readonly string[]) => {
    for (const identity of identities) {
      if (!(await workspace.closeDocument(identity))) return;
    }
  };

  const changeSpace = async (space: Space) => {
    if (space === settings.activeSpace) return;
    if (!(await workspace.persistAllOpenDocuments())) return;
    await onSettingsChange((current) => ({ ...current, activeSpace: space }));
  };

  useEffect(() => {
    let closing = false;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const appWindow = getCurrentWindow();
    void appWindow
      .onCloseRequested(async (event) => {
        event.preventDefault();
        if (closing) return;
        closing = true;
        const closed = await runCloseBarrier(
          workspace.persistAllOpenDocuments,
          () => appWindow.destroy(),
        );
        if (!closed) closing = false;
      })
      .then((stopListening) => {
        if (disposed) stopListening();
        else unlisten = stopListening;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [workspace.persistAllOpenDocuments]);

  const confirmTrashDocument = async (path: string, origin: HTMLElement) => {
    actionOriginRef.current = origin;
    if (!(await workspace.openDocument(path))) return;
    const approved = await showConfirmation(
      messages.app.confirmTrashDocument(titleFromPath(path)),
      { title: messages.app.trashDocumentTitle, kind: "warning" },
    );
    if (approved) await workspace.removeActive();
    restoreActionFocus();
  };

  const confirmTrashFolder = async (path: string, origin: HTMLElement) => {
    actionOriginRef.current = origin;
    const approved = await showConfirmation(messages.app.confirmTrashFolder, {
      title: messages.app.trashFolderTitle,
      kind: "warning",
    });
    if (approved && (await workspace.persistAllOpenDocuments())) {
      await workspace.removeFolderAt(path);
    }
    restoreActionFocus();
  };

  if (workspace.loading) {
    return (
      <WindowFrame>
        <LoadingScreen />
      </WindowFrame>
    );
  }

  return (
    <WindowFrame documentTitle={workspace.activeDocument?.title}>
      <main
        className={`app-shell ${folderVisible ? "has-folders" : ""} ${settings.listPaneOpen ? "has-list" : "content-only"}`}
        data-space={settings.activeSpace}
      >
        {folderVisible && (
          <aside className="pane folder-pane">
            <div className="space-header">
              <SpaceSwitcher
                activeSpace={settings.activeSpace}
                onChange={changeSpace}
                onRootChange={
                  settings.activeSpace === "intent"
                    ? () => void handleRootChange()
                    : undefined
                }
                root={settings.activeSpace === "intent" ? root : null}
              />
              {docsSourceCard}
            </div>
            <header className="pane-header folder-header">
              <strong>{messages.app.folders}</strong>
              {activeSpace === "intent" ? (
                <button
                  className="icon-button"
                  aria-label={createFolderLabel}
                  onClick={() => setDialog("folder")}
                  type="button"
                >
                  <Plus size={15} />
                </button>
              ) : null}
            </header>
            {aiMode ? (
              <FileExplorerTree
                activePath={workspace.activePath}
                documents={workspace.explorerSnapshot.documents}
                expandedPaths={explorerExpandedPaths}
                folders={workspace.explorerSnapshot.folders}
                onOpenDocument={(path) => void workspace.openDocument(path)}
                onSelectFolder={workspace.setSelectedFolder}
                onToggleFolder={toggleExpandedFolder}
                rootLabel={rootEntry?.label ?? undefined}
                rootName={rootName}
                selectedFolder={workspace.selectedFolder}
              />
            ) : (
              <FolderTree
                folders={workspace.snapshot.folders}
                rootName={rootName}
                onMove={(path, origin) => {
                  actionOriginRef.current = origin;
                  workspace.setSelectedFolder(path);
                  setMoveTarget({ kind: "folder", path });
                }}
                onRename={(path, origin) => {
                  actionOriginRef.current = origin;
                  workspace.setSelectedFolder(path);
                  setDialogTargetPath(path);
                  setDialog("rename-folder");
                }}
                onSelect={workspace.setSelectedFolder}
                onTrash={(path, origin) =>
                  void confirmTrashFolder(path, origin)
                }
                selectedPath={workspace.selectedFolder}
              />
            )}
            <button
              className="settings-button"
              onClick={(event) => openSettings(event.currentTarget)}
              type="button"
            >
              <Settings aria-hidden="true" size={15} />
              {messages.app.settings}
            </button>
          </aside>
        )}

        {settings.listPaneOpen && (
          <section className="pane list-pane">
            {!folderVisible && (
              <div className="space-header">
                <SpaceSwitcher
                  activeSpace={settings.activeSpace}
                  onChange={changeSpace}
                />
                {docsSourceCard}
              </div>
            )}
            <header className="pane-header">
              <div>
                <strong>
                  {workspace.selectedFolder === ""
                    ? rootName
                    : folderLabel(workspace.selectedFolder)}
                </strong>
                <span>{documentCountLabel}</span>
              </div>
              <div className="pane-actions">
                <button
                  className="icon-button"
                  aria-label={messages.app.refreshList}
                  onClick={() => void workspace.refresh()}
                  type="button"
                >
                  <RefreshCw aria-hidden="true" size={15} />
                </button>
                {gitFilterVisible ? (
                  <button
                    aria-label={gitFilterLabels[sharedGitFilter]}
                    aria-pressed={sharedGitFilter !== "all"}
                    className="icon-button git-filter-button"
                    data-active={sharedGitFilter !== "all" || undefined}
                    data-git-filter={sharedGitFilter}
                    onClick={() => void cycleGitFilter()}
                    title={gitFilterLabels[sharedGitFilter]}
                    type="button"
                  >
                    <GitFilterIcon aria-hidden="true" size={15} />
                    {GitFilterSecondIcon ? (
                      <GitFilterSecondIcon aria-hidden="true" size={15} />
                    ) : null}
                  </button>
                ) : null}
                <button
                  className="icon-button"
                  aria-label={
                    settings.documentSort === "updated"
                      ? messages.app.sortLatest
                      : messages.app.sortTitle
                  }
                  onClick={() =>
                    updateLayout({
                      documentSort:
                        settings.documentSort === "updated"
                          ? "title"
                          : "updated",
                    })
                  }
                  type="button"
                >
                  {settings.documentSort === "updated" ? (
                    <ArrowDownWideNarrow aria-hidden="true" size={15} />
                  ) : (
                    <ArrowDownAZ aria-hidden="true" size={15} />
                  )}
                </button>
                <button
                  aria-label={densityLabels[settings.documentDensity]}
                  className="icon-button"
                  data-density={settings.documentDensity}
                  onClick={() =>
                    updateLayout({ documentDensity: densityControl.next })
                  }
                  type="button"
                >
                  <DensityIcon aria-hidden="true" size={15} />
                </button>
                <button
                  className="icon-button"
                  aria-label={createDocumentLabel}
                  disabled={aiMode && workspace.rootUnavailable}
                  onClick={() => setDialog("document")}
                  type="button"
                >
                  <Plus aria-hidden="true" size={15} />
                </button>
              </div>
            </header>
            <DocumentList
              density={settings.documentDensity}
              documents={sortedDocuments}
              emptyMessage={
                documentFilter && gitFilter !== "all"
                  ? filteredEmptyMessages[gitFilter]
                  : undefined
              }
              ensureSelectedVisible={aiMode}
              parentPathFrom={
                documentFilter ? workspace.selectedFolder : undefined
              }
              readOnly={activeSpace === "docs"}
              snippets={workspace.visibleSnippets}
              onMove={(path, origin) => {
                actionOriginRef.current = origin;
                void workspace.openDocument(path).then((opened) => {
                  if (opened) setMoveTarget({ kind: "document", path });
                });
              }}
              onRename={(path, origin) => {
                actionOriginRef.current = origin;
                void workspace.openDocument(path).then((opened) => {
                  if (opened) setDialog("rename-document");
                });
              }}
              onSelect={(path) => void workspace.openDocument(path)}
              onTrash={(path, origin) =>
                void confirmTrashDocument(path, origin)
              }
              selectedPath={workspace.activePath}
            />
            {!folderVisible && (
              <button
                className="settings-button"
                onClick={(event) => openSettings(event.currentTarget)}
                type="button"
              >
                <Settings aria-hidden="true" size={15} />
                {messages.app.settings}
              </button>
            )}
          </section>
        )}

        <section className="content-pane">
          <TabBar
            activePath={workspace.activePath}
            docsMode={false}
            documents={workspace.openDocuments}
            fullPathLabels={activeSpace === "docs"}
            leadingAction={
              <button
                aria-label={layoutControl.label}
                className="icon-button header-cycle-button layout-cycle-button"
                data-layout={layoutControl.state}
                onClick={() =>
                  updateLayout(nextPaneLayout(effectivePaneLayout))
                }
                title={layoutControl.label}
                type="button"
              >
                <PanelLeft aria-hidden="true" size={16} />
              </button>
            }
            onClose={closeTab}
            onCloseMany={closeTabs}
            onSelect={(identity) => void selectTab(identity)}
            trailingActions={
              workspace.activeDocument ? (
                <>
                  <button
                    aria-label={messages.app.reloadCurrentDocument}
                    className="icon-button current-document-reload"
                    disabled={
                      workspace.saveStatus === "saving" ||
                      workspace.reloadingCurrentDocument
                    }
                    onClick={() => void workspace.reloadCurrentDocument()}
                    title={messages.app.reloadCurrentDocument}
                    type="button"
                  >
                    <RefreshCw aria-hidden="true" size={15} />
                  </button>
                  <button
                    aria-label={messages.app.exportPdf}
                    className="icon-button current-document-export"
                    onClick={() => {
                      void whenMermaidDiagramsSettled()
                        .then(printDocument)
                        .catch((cause: unknown) => {
                          setDocumentSourceError(
                            cause instanceof Error
                              ? cause.message
                              : String(cause),
                          );
                        });
                    }}
                    title={messages.app.exportPdf}
                    type="button"
                  >
                    <FileDown aria-hidden="true" size={15} />
                  </button>
                  {workspace.saveStatus === "dirty" ||
                  workspace.saveStatus === "saving" ||
                  workspace.saveStatus === "error" ? (
                    <span className={`save-status ${workspace.saveStatus}`}>
                      {saveLabel(workspace.saveStatus, messages)}
                    </span>
                  ) : null}
                  {aiMode &&
                  workspace.activeDocument.mode === "view" &&
                  diffBaselineMatchesActiveDocument ? (
                    <button
                      aria-label={diffViewLabels[diffView]}
                      aria-pressed={diffView !== "off"}
                      className="icon-button header-cycle-button diff-toggle-button"
                      data-active={diffView !== "off" || undefined}
                      data-diff-view={diffView}
                      onClick={() => {
                        const next = DIFF_VIEW_CONTROLS[diffView].next;
                        // The mirror of the reset in `openDocumentFind`: the
                        // diff surface hides the body Find highlights, so
                        // entering diff retires the overlay rather than
                        // stranding it over a hidden document. Focus stays on
                        // this button instead of returning to the find origin.
                        if (next !== "off") setFindOpen(false);
                        setDiffView(next);
                      }}
                      title={diffViewLabels[diffView]}
                      type="button"
                    >
                      <DiffViewIcon aria-hidden="true" size={15} />
                    </button>
                  ) : null}
                  {modeControl ? (
                    <button
                      aria-label={modeControl.label}
                      className="icon-button header-cycle-button mode-cycle-button"
                      data-mode={workspace.activeDocument.mode}
                      onClick={() => workspace.setMode(modeControl.next)}
                      title={modeControl.label}
                      type="button"
                    >
                      <ModeIcon aria-hidden="true" size={16} />
                    </button>
                  ) : null}
                </>
              ) : null
            }
          />

          {findOpen && workspace.activeDocument ? (
            <DocumentFindBar
              activeIndex={normalizedFindIndex}
              inputRef={findInputRef}
              matches={findMatches.length}
              messages={messages.app}
              onClose={closeDocumentFind}
              onMove={moveDocumentFind}
              onQueryChange={(query) => {
                setFindQuery(query);
                setFindActiveResult(0);
              }}
              query={findQuery}
            />
          ) : null}

          {(documentSourceError ?? workspaceErrorMessage) && (
            <div className="inline-notice" role="alert">
              <span>{documentSourceError ?? workspaceErrorMessage}</span>
              <button
                className="icon-button"
                aria-label={messages.app.closeError}
                onClick={
                  documentSourceError
                    ? () => setDocumentSourceError(null)
                    : workspace.clearError
                }
                type="button"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {workspace.activeDocument ? (
            <div
              className={`document-surface ${workspace.activeDocument.mode === "split" ? "is-split" : ""}`}
              data-mode={workspace.activeDocument.mode}
            >
              <div
                className={`editor-surface ${workspace.activeDocument.mode === "view" ? "is-hidden" : ""}`}
              >
                <MarkdownEditor
                  documentKey={workspace.activeDocument.path}
                  findActiveIndex={
                    findOpen && findMatches.length > 0
                      ? normalizedFindIndex
                      : null
                  }
                  findMatches={findOpen ? findMatches : undefined}
                  onChange={workspace.updateBody}
                  openDocumentKeys={workspace.openDocuments.map(
                    (document) => document.path,
                  )}
                  value={workspace.activeDocument.body}
                  visible={workspace.activeDocument.mode !== "view"}
                />
              </div>
              {diffActive ? (
                <DocumentDiffView
                  baseline={diffBaseline.body}
                  body={workspace.activeDocument.body}
                  cleanLabel={messages.app.diffClean}
                  variant={diffView === "full" ? "full" : "changes"}
                />
              ) : null}
              <MarkdownView
                body={workspace.activeDocument.body}
                className={
                  workspace.activeDocument.mode === "edit" || diffActive
                    ? "print-only"
                    : undefined
                }
                copyFileNameCopiedText={messages.app.copyFileNameCopied}
                copyFileNameLabel={messages.app.copyFileName}
                copyFileNameText={messages.app.copyFileNameShort}
                copyFilePathCopiedText={messages.app.copyFilePathCopied}
                copyFilePathLabel={messages.app.copyFilePath}
                copyFilePathText={messages.app.copyFilePathShort}
                documentPath={workspace.activeDocument.path}
                findActiveIndex={
                  findOpen && findMatches.length > 0
                    ? normalizedFindIndex
                    : null
                }
                findMatches={findOpen ? findMatches : undefined}
                mermaidErrorText={messages.app.mermaidRenderError}
                root={workspace.activeDocument.root}
                showPath={aiMode}
                updatedLabel={messages.app.documentUpdated}
                updatedLocale={messages.locale}
                updatedMs={workspace.activeDocument.mtimeMs}
              />
            </div>
          ) : (
            <div className="content-empty">
              {settings.activeSpace === "intent" ? (
                <p>
                  {messages.app.intentEmptyLead}
                  <br />
                  {messages.app.intentEmptyTail}
                </p>
              ) : (
                <p>
                  {messages.app.docsEmptyLead}
                  <br />
                  {messages.app.docsEmptyTail}
                </p>
              )}
              <button
                className="primary-button"
                onClick={() =>
                  activeSpace === "docs"
                    ? void openDocsFolder()
                    : setDialog("document")
                }
                type="button"
              >
                {activeSpace === "docs"
                  ? messages.app.chooseDocsRoot
                  : createDocumentLabel}
              </button>
            </div>
          )}
        </section>

        <NameDialog
          initialValue={
            dialog === "rename-document"
              ? workspace.activeDocument?.title
              : dialog === "rename-folder"
                ? folderLabel(dialogTargetPath ?? "")
                : ""
          }
          label={
            dialog === "document"
              ? createDocumentFieldLabel
              : dialog === "folder"
                ? createFolderFieldLabel
                : dialog === "rename-document"
                  ? messages.dialogs.documentName
                  : messages.dialogs.folderName
          }
          onCancel={closeActionDialog}
          onSubmit={async (value) => {
            if (dialog === "document") await workspace.addDocument(value);
            if (dialog === "folder") await workspace.addFolder(value);
            if (dialog === "rename-document")
              await workspace.renameActive(value);
            if (dialog === "rename-folder" && dialogTargetPath)
              await workspace.renameFolderAt(dialogTargetPath, value);
            closeActionDialog();
          }}
          open={dialog !== null}
          submitLabel={
            dialog === "rename-document" || dialog === "rename-folder"
              ? messages.dialogs.rename
              : messages.dialogs.create
          }
          title={
            dialog === "document"
              ? createDocumentLabel
              : dialog === "rename-document"
                ? messages.dialogs.renameDocument
                : dialog === "rename-folder"
                  ? messages.dialogs.renameFolder
                  : createFolderLabel
          }
        />
        <NameDialog
          initialValue={labelTarget?.label ?? ""}
          label={messages.docsRoots.labelField}
          onCancel={() => {
            setLabelTarget(null);
            restoreActionFocus();
          }}
          onSubmit={savePinnedLabel}
          open={labelTarget !== null}
          submitLabel={messages.docsRoots.saveLabel}
          title={messages.docsRoots.labelTitle}
          validate={validateDocsFolderLabel}
          validationMessage={messages.docsRoots.labelInvalid}
        />
        <MoveDialog
          destinations={moveDestinations}
          onCancel={closeActionDialog}
          onSubmit={async (destination) => {
            if (moveTarget?.kind === "document") {
              await workspace.moveActive(destination);
            }
            if (moveTarget?.kind === "folder") {
              await workspace.moveFolderAt(moveTarget.path, destination);
            }
            closeActionDialog();
          }}
          open={moveTarget !== null}
          title={
            moveTarget?.kind === "folder"
              ? messages.dialogs.moveFolder
              : messages.dialogs.moveDocument
          }
        />
        <SettingsDialog
          language={settings.language}
          spacePalette={settings.spacePalette}
          onClose={closeSettings}
          onLanguageChange={(language) => updateLayout({ language })}
          onSpacePaletteChange={(spacePalette) =>
            updateLayout({ spacePalette })
          }
          onThemeChange={(theme) => updateLayout({ theme })}
          onWritingFontChange={(writingFont) => updateLayout({ writingFont })}
          open={settingsOpen}
          theme={settings.theme}
          writingFont={settings.writingFont}
        />
      </main>
    </WindowFrame>
  );
}

async function chooseLibrary(title: string): Promise<string | null> {
  const selected = await open({
    title,
    directory: true,
    multiple: false,
  });
  return typeof selected === "string" ? selected : null;
}

function messageFromUnknown(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function toBaselineBody(content: string): string {
  try {
    return parseMarkdown(content).body;
  } catch {
    return content;
  }
}

function folderLabel(path: string): string {
  return path.split("/").at(-1) ?? path;
}

function parentPath(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

function titleFromPath(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}

function saveLabel(
  status: ReturnType<typeof useLibraryWorkspace>["saveStatus"],
  messages: Messages,
): string {
  if (status === "dirty") return messages.save.dirty;
  if (status === "saving") return messages.save.saving;
  if (status === "saved") return messages.save.saved;
  if (status === "error") return messages.save.error;
  return "";
}

function sameSession(left: TabSession, right: TabSession): boolean {
  return (
    left.activePath === right.activePath &&
    left.paths.length === right.paths.length &&
    left.paths.every((path, index) => path === right.paths[index])
  );
}
