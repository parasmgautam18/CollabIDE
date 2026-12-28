import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { ExecutionResult, ExecutionStatus } from '../App';

interface OutputPanelProps {
  status: ExecutionStatus;
  result: ExecutionResult | null;
  activeJobId: string | null;
  onClear: () => void;
}

const STATUS_BADGE: Record<
  ExecutionStatus,
  { label: string; className: string; icon: 'idle' | 'spin' | 'ok' | 'err' }
> = {
  idle: {
    label: 'Ready',
    className: 'bg-slate-800/70 text-slate-400 ring-slate-700/70',
    icon: 'idle',
  },
  queued: {
    label: 'Queued',
    className: 'bg-amber-500/15 text-amber-300 ring-amber-500/35',
    icon: 'spin',
  },
  running: {
    label: 'Running',
    className: 'bg-sky-500/15 text-sky-300 ring-sky-500/35',
    icon: 'spin',
  },
  completed: {
    label: 'Completed',
    className: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/35',
    icon: 'ok',
  },
  error: {
    label: 'Error',
    className: 'bg-rose-500/15 text-rose-300 ring-rose-500/35',
    icon: 'err',
  },
  timeout: {
    label: 'Timed Out',
    className: 'bg-orange-500/15 text-orange-300 ring-orange-500/35',
    icon: 'err',
  },
};

export function OutputPanel({
  status,
  result,
  activeJobId,
  onClear,
}: OutputPanelProps) {
  const badge = STATUS_BADGE[status];
  const isBusy = status === 'queued' || status === 'running';

  return (
    <section
      aria-label="Execution output"
      className="flex h-full min-h-0 flex-col bg-[#0b0e14]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-slate-800/80 bg-[#101620] px-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-slate-400" />
          <span className="text-xs font-semibold text-slate-200">Output</span>
          <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/20">
            Docker Sandbox
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badge.className}`}
          >
            {badge.icon === 'spin' && <Loader2 className="h-3 w-3 animate-spin" />}
            {badge.icon === 'ok' && <CheckCircle2 className="h-3 w-3" />}
            {badge.icon === 'err' && <AlertCircle className="h-3 w-3" />}
            {badge.label}
          </span>

          <button
            type="button"
            onClick={onClear}
            disabled={!result || isBusy}
            className="flex h-6 w-6 items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-35"
            title="Clear output"
            aria-label="Clear output"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed">
        {isBusy && (
          <div className="flex flex-col items-start gap-2 rounded-lg border border-slate-800 bg-[#0f141d] p-4">
            <div className="flex items-center gap-2 text-slate-200">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span className="font-sans text-xs font-medium">
                {status === 'queued'
                  ? 'Job queued in BullMQ — waiting for worker...'
                  : 'Executing inside isolated Docker sandbox...'}
              </span>
            </div>
            <p className="font-sans text-[11px] text-slate-500">
              {activeJobId ? `Job ${activeJobId.slice(0, 12)} · ` : ''}
              Limits: no network · 128m RAM · 0.5 CPU · 64 PIDs · 5s timeout.
            </p>
          </div>
        )}

        {!isBusy && !result && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center font-sans">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-[#0f141d] text-slate-500">
              <Terminal className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium text-slate-300">No output yet</p>
            <p className="max-w-xs text-xs text-slate-500">
              Click <span className="font-semibold text-emerald-400">Run</span> or press{' '}
              <kbd className="rounded border border-slate-700 bg-slate-800/80 px-1 py-0.5 font-mono text-[10px] text-slate-300">
                Ctrl/⌘ + Enter
              </kbd>{' '}
              to execute your code in an isolated container.
            </p>
          </div>
        )}

        {!isBusy && result && (
          <div className="flex flex-col gap-4">
            {result.stdout && (
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  stdout
                </div>
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-slate-800/90 bg-[#0f141d] p-3 text-slate-100">
                  {result.stdout}
                </pre>
              </div>
            )}

            {result.stderr && (
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-rose-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                  stderr
                </div>
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-rose-500/25 bg-rose-950/20 p-3 text-rose-200">
                  {result.stderr}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>

      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-slate-800/80 bg-[#0f141d] px-3 font-mono text-[11px] text-slate-500">
        {result ? (
          <>
            <div className="flex items-center gap-3">
              <span
                className={
                  result.timedOut
                    ? 'text-orange-400'
                    : result.exitCode === 0
                      ? 'text-emerald-400'
                      : 'text-rose-400'
                }
              >
                {result.timedOut ? `exit ${result.exitCode} (timeout)` : `exit ${result.exitCode}`}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {result.executionTimeMs} ms
              </span>
            </div>
            <div className="flex items-center gap-3">
              {(result.jobId || activeJobId) && (
                <span className="hidden text-slate-600 sm:inline">
                  {(result.jobId ?? activeJobId ?? '').slice(0, 12)}
                </span>
              )}
              <span>{result.completedAt}</span>
            </div>
          </>
        ) : (
          <>
            <span>Limits: 128m RAM · 0.5 CPU · 5s timeout</span>
            <span>idle</span>
          </>
        )}
      </footer>
    </section>
  );
}
