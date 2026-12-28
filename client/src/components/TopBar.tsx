import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Code2,
  Loader2,
  Play,
  RotateCcw,
  Share2,
} from 'lucide-react';
import type { ExecutionStatus, Language } from '../App';
import type { CollabUser, ConnectionStatus } from '../hooks/useCollabRoom';
import { ActiveUsers } from './ActiveUsers';

interface TopBarProps {
  roomId: string;
  language: Language;
  onLanguageChange: (language: Language) => void;
  onRun: () => void;
  onReset: () => void;
  isRunning: boolean;
  executionStatus: ExecutionStatus;
  users: CollabUser[];
  connectionStatus: ConnectionStatus;
  localUserName: string;
  onRenameLocalUser: (nextName: string) => void;
}

const LANGUAGE_OPTIONS: ReadonlyArray<{ id: Language; label: string; badge: string }> = [
  { id: 'cpp', label: 'C++', badge: 'C++23' },
  { id: 'python', label: 'Python', badge: '3.11' },
];

export function TopBar({
  roomId,
  language,
  onLanguageChange,
  onRun,
  onReset,
  isRunning,
  executionStatus,
  users,
  connectionStatus,
  localUserName,
  onRenameLocalUser,
}: TopBarProps) {
  const [copied, setCopied] = useState(false);

  const isMac =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);
  const runShortcutLabel = isMac ? '⌘↵' : 'Ctrl+↵';

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function handleCopyRoomLink() {
    const shareUrl = window.location.href;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
    } catch {
      const input = document.createElement('textarea');
      input.value = shareUrl;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopied(true);
    }
  }

  const runButtonLabel =
    executionStatus === 'queued'
      ? 'Queued...'
      : executionStatus === 'running'
        ? 'Running...'
        : 'Run';

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-800/90 bg-[#0f141d] px-4">
      <div className="flex min-w-0 items-center gap-3">
        <Link
          to="/"
          className="flex shrink-0 items-center gap-2 rounded-lg px-1.5 py-1 text-slate-100 transition hover:bg-slate-800/70"
          title="Back to lobby"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
            <Code2 className="h-4 w-4" />
          </span>
          <span className="hidden text-sm font-semibold tracking-tight sm:inline">
            Collab<span className="text-sky-400">IDE</span>
          </span>
        </Link>

        <span className="h-5 w-px bg-slate-800" aria-hidden="true" />

        <div className="flex min-w-0 items-center gap-2 rounded-md border border-slate-800 bg-[#0b0e14] px-2.5 py-1">
          <span className="hidden text-xs font-medium text-slate-500 md:inline">Room</span>
          <code className="truncate font-mono text-xs text-slate-200">{roomId}</code>
          <button
            type="button"
            onClick={handleCopyRoomLink}
            className="ml-1 flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            title="Copy shareable room link"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span className="hidden text-emerald-400 sm:inline">Copied</span>
              </>
            ) : (
              <>
                <Share2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Share</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2.5">
        <ActiveUsers
          users={users}
          connectionStatus={connectionStatus}
          localName={localUserName}
          onRenameLocalUser={onRenameLocalUser}
        />

        <span className="hidden h-5 w-px bg-slate-800 sm:block" aria-hidden="true" />

        <div
          role="group"
          aria-label="Language selector"
          className="flex items-center rounded-lg border border-slate-800 bg-[#0b0e14] p-0.5"
        >
          {LANGUAGE_OPTIONS.map((option) => {
            const active = language === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => onLanguageChange(option.id)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? option.id === 'cpp'
                      ? 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/40'
                      : 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{option.label}</span>
                <span className="hidden text-[10px] opacity-70 md:inline">{option.badge}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onReset}
          disabled={isRunning}
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-[#0b0e14] text-slate-400 transition hover:border-slate-700 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
          title="Reset starter snippet"
          aria-label="Reset starter snippet"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onRun}
          disabled={isRunning}
          className="flex h-8 items-center gap-2 rounded-lg bg-emerald-500 px-3.5 text-xs font-semibold text-slate-950 shadow-sm shadow-emerald-500/20 transition hover:bg-emerald-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-emerald-500/50 disabled:text-slate-900"
        >
          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current" />
          )}
          <span>{runButtonLabel}</span>
          {!isRunning && (
            <kbd className="hidden rounded bg-emerald-950/25 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-950 sm:inline">
              {runShortcutLabel}
            </kbd>
          )}
        </button>
      </div>
    </header>
  );
}
