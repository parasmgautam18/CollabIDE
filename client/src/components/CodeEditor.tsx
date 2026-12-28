import { useEffect, useRef, useState } from 'react';
import Editor, { loader, type BeforeMount, type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/languages/definitions/cpp/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import { Loader2, Wifi, WifiOff } from 'lucide-react';
import { MonacoBinding } from 'y-monaco';
import type { WebsocketProvider } from 'y-websocket';
import type * as Y from 'yjs';
import type { Language } from '../App';
import type { CollabUser, ConnectionStatus } from '../hooks/useCollabRoom';

const monacoGlobal = globalThis as typeof globalThis & {
  MonacoEnvironment?: { getWorker: () => Worker };
};
if (!monacoGlobal.MonacoEnvironment) {
  monacoGlobal.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
  };
}

loader.config({ monaco });

export type MonacoEditorInstance = Parameters<OnMount>[0];
export type MonacoNamespace = Parameters<OnMount>[1];
type MonacoTextModel = ReturnType<MonacoEditorInstance['getModel']>;

interface CodeEditorProps {
  roomId: string;
  language: Language;
  yText: Y.Text | null;
  awareness: WebsocketProvider['awareness'] | null;
  users: CollabUser[];
  connectionStatus: ConnectionStatus;
  isSynced: boolean;
  onRunShortcut: () => void;
}

const LANGUAGE_META: Record<
  Language,
  { monacoId: string; fileName: string; label: string; tabSize: number }
> = {
  cpp: {
    monacoId: 'cpp',
    fileName: 'main.cpp',
    label: 'C++23 (g++ 16)',
    tabSize: 2,
  },
  python: {
    monacoId: 'python',
    fileName: 'main.py',
    label: 'Python 3.11',
    tabSize: 4,
  },
};

const THEME_NAME = 'collab-dark';
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function hexToRgba(hex: string, alpha: number): string {
  const normalized = HEX_COLOR_PATTERN.test(hex) ? hex : '#38bdf8';
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function escapeCssContent(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ');
}

export function CodeEditor({
  roomId,
  language,
  yText,
  awareness,
  users,
  connectionStatus,
  isSynced,
  onRunShortcut,
}: CodeEditorProps) {
  const [cursorPosition, setCursorPosition] = useState({ line: 1, column: 1 });
  const [editorInstance, setEditorInstance] =
    useState<MonacoEditorInstance | null>(null);
  const [editorModel, setEditorModel] = useState<MonacoTextModel>(null);
  const [hasDisconnected, setHasDisconnected] = useState(false);
  const runShortcutRef = useRef(onRunShortcut);

  useEffect(() => {
    if (connectionStatus === 'disconnected') {
      setHasDisconnected(true);
    } else if (connectionStatus === 'connected') {
      setHasDisconnected(false);
    }
  }, [connectionStatus]);

  useEffect(() => {
    runShortcutRef.current = onRunShortcut;
  }, [onRunShortcut]);

  const meta = LANGUAGE_META[language];
  const modelPath = `${encodeURIComponent(roomId)}/${meta.fileName}`;

  // Inject dynamic CSS rules for every remote user's colored cursor and name badge.
  useEffect(() => {
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-collab-cursors', 'true');
    const rules = users
      .filter((user) => !user.isLocal)
      .map((user) => {
        const safeColor = HEX_COLOR_PATTERN.test(user.color)
          ? user.color
          : '#38bdf8';
        const safeName = escapeCssContent(user.name);
        return `
          .yRemoteSelection-${user.clientId} {
            background-color: ${hexToRgba(safeColor, 0.24)};
          }
          .yRemoteSelectionHead-${user.clientId} {
            border-left-color: ${safeColor};
          }
          .yRemoteSelectionHead-${user.clientId}::after {
            content: "${safeName}";
            background-color: ${safeColor};
          }
        `;
      })
      .join('\n');

    styleEl.textContent = rules;
    document.head.appendChild(styleEl);

    return () => {
      styleEl.remove();
    };
  }, [users]);

  // Bind the active Monaco model to the matching language Y.Text CRDT.
  useEffect(() => {
    if (!editorInstance || !editorModel || !yText || !awareness) {
      return;
    }
    if (editorModel.isDisposed()) {
      return;
    }
    const modelUriPath = editorModel.uri.path;
    if (!modelUriPath.endsWith(`/${meta.fileName}`)) {
      return;
    }

    const binding = new MonacoBinding(
      yText,
      editorModel,
      new Set([editorInstance]),
      awareness
    );

    return () => {
      binding.destroy();
    };
  }, [editorInstance, editorModel, yText, awareness, meta.fileName]);

  const handleBeforeMount: BeforeMount = (monaco) => {
    monaco.editor.defineTheme(THEME_NAME, {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '64748b', fontStyle: 'italic' },
        { token: 'keyword', foreground: '38bdf8' },
        { token: 'string', foreground: '34d399' },
        { token: 'number', foreground: 'fbbf24' },
        { token: 'type', foreground: 'a78bfa' },
      ],
      colors: {
        'editor.background': '#0d1117',
        'editor.foreground': '#e2e8f0',
        'editor.lineHighlightBackground': '#161c27',
        'editor.selectionBackground': '#0ea5e933',
        'editorCursor.foreground': '#38bdf8',
        'editorLineNumber.foreground': '#475569',
        'editorLineNumber.activeForeground': '#94a3b8',
        'editorGutter.background': '#0d1117',
        'editorWidget.background': '#111827',
        'editorWidget.border': '#1e293b',
      },
    });
  };

  const handleMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      runShortcutRef.current();
    });

    editor.onDidChangeCursorPosition((event) => {
      setCursorPosition({
        line: event.position.lineNumber,
        column: event.position.column,
      });
    });

    editor.onDidChangeModel(() => {
      setEditorModel(editor.getModel());
    });

    const initialPosition = editor.getPosition();
    if (initialPosition) {
      setCursorPosition({
        line: initialPosition.lineNumber,
        column: initialPosition.column,
      });
    }

    setEditorInstance(editor);
    setEditorModel(editor.getModel());
  };

  useEffect(() => {
    if (!editorInstance) return;
    const currentModel = editorInstance.getModel();
    setEditorModel(currentModel);
  }, [editorInstance, modelPath]);

  const remoteCount = users.filter((user) => !user.isLocal).length;
  const showDisconnectedBanner = !isSynced && hasDisconnected;
  const configuredWsUrl = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0d1117]">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-slate-800/80 bg-[#101620] px-3">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              language === 'cpp' ? 'bg-sky-400' : 'bg-amber-400'
            }`}
          />
          <span className="font-mono text-xs font-medium text-slate-200">
            {meta.fileName}
          </span>
          {!isSynced && !hasDisconnected && (
            <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              Syncing...
            </span>
          )}
          {showDisconnectedBanner && (
            <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
              <WifiOff className="h-2.5 w-2.5" />
              Read-only · Offline
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] font-medium text-slate-500">
          {connectionStatus === 'connected' ? (
            <span className="inline-flex items-center gap-1 text-emerald-400/90">
              <Wifi className="h-3 w-3" />
              <span>
                {remoteCount === 0
                  ? 'Synced'
                  : `${remoteCount} peer${remoteCount === 1 ? '' : 's'} live`}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-400/90">
              <WifiOff className="h-3 w-3" />
              <span>{connectionStatus === 'connecting' ? 'Connecting' : 'Offline'}</span>
            </span>
          )}
        </div>
      </div>

      {showDisconnectedBanner && (
        <div
          role="alert"
          className="flex shrink-0 items-start gap-2.5 border-b border-rose-500/25 bg-rose-950/35 px-3.5 py-2 text-xs text-rose-200"
        >
          <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <p className="leading-snug">
            <span className="font-semibold text-rose-100">
              Cannot reach the real-time sync server.
            </span>{' '}
            The editor stays read-only until connected. Make sure the Node WebSocket server is
            running
            {configuredWsUrl ? (
              <>
                {' '}
                at <code className="rounded bg-rose-900/50 px-1 font-mono text-[11px]">{configuredWsUrl}</code>
              </>
            ) : (
              <>
                , or set <code className="rounded bg-rose-900/50 px-1 font-mono text-[11px]">VITE_WS_URL</code> (e.g.{' '}
                <code className="rounded bg-rose-900/50 px-1 font-mono text-[11px]">wss://api.yourdomain.com/ws</code>) and redeploy if hosted on Vercel
              </>
            )}
            .
          </p>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <Editor
          height="100%"
          path={modelPath}
          defaultLanguage={meta.monacoId}
          language={meta.monacoId}
          theme={THEME_NAME}
          defaultValue=""
          beforeMount={handleBeforeMount}
          onMount={handleMount}
          loading={
            <div className="flex h-full w-full items-center justify-center gap-2 bg-[#0d1117] text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span>Loading editor...</span>
            </div>
          }
          options={{
            fontFamily:
              "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
            fontSize: 14,
            fontLigatures: true,
            lineHeight: 22,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            automaticLayout: true,
            tabSize: meta.tabSize,
            insertSpaces: true,
            padding: { top: 22, bottom: 14 },
            cursorBlinking: 'smooth',
            cursorSmoothCaretAnimation: 'on',
            smoothScrolling: true,
            renderLineHighlight: 'all',
            bracketPairColorization: { enabled: true },
            wordWrap: 'off',
            overviewRulerBorder: false,
            readOnly: !isSynced,
          }}
        />
      </div>

      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-slate-800/80 bg-[#0f141d] px-3 font-mono text-[11px] text-slate-500">
        <div className="flex items-center gap-3">
          <span>
            Ln {cursorPosition.line}, Col {cursorPosition.column}
          </span>
          <span>Spaces: {meta.tabSize}</span>
          <span className="hidden sm:inline">UTF-8</span>
        </div>
        <span className="text-slate-400">{meta.label}</span>
      </footer>
    </div>
  );
}
