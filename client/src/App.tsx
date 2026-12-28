import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Navigate,
  Route,
  Routes,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { ArrowRight, Code2, Cpu, ShieldCheck, Users } from 'lucide-react';
import { CodeEditor } from './components/CodeEditor';
import { OutputPanel } from './components/OutputPanel';
import { TopBar } from './components/TopBar';
import { useCollabRoom } from './hooks/useCollabRoom';
import { pollExecutionResult, submitExecution } from './services/api';

export type Language = 'cpp' | 'python';

export type ExecutionStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'completed'
  | 'error'
  | 'timeout';

export interface ExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  executionTimeMs: number;
  completedAt: string;
  language: Language;
  timedOut?: boolean;
  truncated?: boolean;
  jobId?: string;
}

const DEFAULT_SNIPPETS: Record<Language, string> = {
  cpp: `#include <iostream>
#include <vector>

int main() {
  std::vector<int> fib = {0, 1};
  for (int i = 2; i < 10; ++i) {
    fib.push_back(fib[i - 1] + fib[i - 2]);
  }

  std::cout << "Hello from CollabIDE (C++23)!\\n";
  std::cout << "Fibonacci: ";
  for (int value : fib) {
    std::cout << value << " ";
  }
  std::cout << "\\n";
  return 0;
}
`,
  python: `def fibonacci(n: int) -> list[int]:
    seq = [0, 1]
    while len(seq) < n:
        seq.append(seq[-1] + seq[-2])
    return seq[:n]


if __name__ == "__main__":
    print("Hello from CollabIDE (Python 3.11)!")
    print("Fibonacci:", fibonacci(10))
`,
};

function generateRoomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

function normalizeRoomInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const match = trimmed.match(/\/room\/([^/?#]+)/);
  const candidate = match ? decodeURIComponent(match[1]) : trimmed;
  return candidate.replace(/\s+/g, '-').slice(0, 64);
}

function formatCurrentTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function createClientErrorResult(
  language: Language,
  message: string,
  jobId?: string
): ExecutionResult {
  return {
    stdout: '',
    stderr: message,
    exitCode: -1,
    executionTimeMs: 0,
    completedAt: formatCurrentTime(),
    language,
    jobId,
  };
}

function HomePage() {
  const navigate = useNavigate();
  const [roomInput, setRoomInput] = useState('');

  function handleCreateRoom() {
    navigate(`/room/${generateRoomId()}`);
  }

  function handleJoinRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const roomId = normalizeRoomInput(roomInput);
    if (!roomId) return;
    navigate(`/room/${encodeURIComponent(roomId)}`);
  }

  return (
    <main className="flex min-h-full flex-col items-center justify-center bg-[#0b0e14] px-4 py-12">
      <div className="w-full max-w-xl rounded-2xl border border-slate-800/90 bg-[#0f141d] p-8 shadow-2xl shadow-black/40">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
            <Code2 className="h-6 w-6" />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-100">
              Collab<span className="text-sky-400">IDE</span>
            </h1>
            <p className="text-xs text-slate-400">
              Real-time collaborative coding &amp; sandboxed execution
            </p>
          </div>
        </div>

        <p className="mb-6 text-sm leading-relaxed text-slate-300">
          Open a shared workspace with Monaco Editor, collaborate with live CRDT cursors, switch
          between C++23 and Python 3.11, and run code inside isolated Docker sandboxes via
          BullMQ and Redis.
        </p>

        <button
          type="button"
          onClick={handleCreateRoom}
          className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-sky-500/20 transition hover:bg-sky-400 active:scale-[0.99]"
        >
          <span>Create New Room</span>
          <ArrowRight className="h-4 w-4" />
        </button>

        <div className="relative my-5 flex items-center">
          <div className="flex-grow border-t border-slate-800" />
          <span className="mx-3 shrink-0 text-[11px] font-medium uppercase tracking-wider text-slate-500">
            or join existing
          </span>
          <div className="flex-grow border-t border-slate-800" />
        </div>

        <form onSubmit={handleJoinRoom} className="flex gap-2">
          <input
            type="text"
            value={roomInput}
            onChange={(event) => setRoomInput(event.target.value)}
            placeholder="Enter room ID or paste room URL..."
            className="min-w-0 flex-1 rounded-xl border border-slate-800 bg-[#0b0e14] px-3.5 py-2.5 font-mono text-sm text-slate-100 placeholder:font-sans placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
          />
          <button
            type="submit"
            disabled={!normalizeRoomInput(roomInput)}
            className="shrink-0 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-100 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Join
          </button>
        </form>

        <div className="mt-7 grid grid-cols-3 gap-2.5 border-t border-slate-800/80 pt-5 text-[11px] text-slate-400">
          <div className="flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span>CRDT Sync</span>
          </div>
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>Docker Sandbox</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>BullMQ Queue</span>
          </div>
        </div>
      </div>
    </main>
  );
}

function RoomPage() {
  const { roomId = 'default' } = useParams<{ roomId: string }>();
  const [language, setLanguage] = useState<Language>('cpp');
  const [statuses, setStatuses] = useState<Record<Language, ExecutionStatus>>({
    cpp: 'idle',
    python: 'idle',
  });
  const [results, setResults] = useState<Record<Language, ExecutionResult | null>>({
    cpp: null,
    python: null,
  });
  const [activeJobIds, setActiveJobIds] = useState<Record<Language, string | null>>({
    cpp: null,
    python: null,
  });
  const [editorWidthPct, setEditorWidthPct] = useState(62);
  const [isDragging, setIsDragging] = useState(false);

  const {
    awareness,
    connectionStatus,
    isSynced,
    users,
    localUser,
    getText,
    seedLanguageIfEmpty,
    resetLanguageContent,
    renameLocalUser,
  } = useCollabRoom(roomId, language);

  const activeYText = getText(language);

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const abortControllersRef = useRef<Record<Language, AbortController | null>>({
    cpp: null,
    python: null,
  });

  const abortLanguageRequest = useCallback((targetLanguage: Language) => {
    const controller = abortControllersRef.current[targetLanguage];
    if (controller) {
      controller.abort();
      abortControllersRef.current[targetLanguage] = null;
    }
  }, []);

  const abortAllRequests = useCallback(() => {
    abortLanguageRequest('cpp');
    abortLanguageRequest('python');
  }, [abortLanguageRequest]);

  useEffect(() => {
    abortAllRequests();
    setStatuses({ cpp: 'idle', python: 'idle' });
    setResults({ cpp: null, python: null });
    setActiveJobIds({ cpp: null, python: null });
    return abortAllRequests;
  }, [roomId, abortAllRequests]);

  useEffect(() => {
    if (!isSynced) return;
    seedLanguageIfEmpty(language, DEFAULT_SNIPPETS[language]);
  }, [isSynced, language, seedLanguageIfEmpty]);

  const currentStatus = statuses[language];
  const currentResult = results[language];
  const currentJobId = activeJobIds[language];
  const isRunning = currentStatus === 'queued' || currentStatus === 'running';

  const handleRun = useCallback(() => {
    const activeLang = language;
    const activeCode = getText(activeLang)?.toString() ?? '';
    const activeStatus = statuses[activeLang];

    if (activeStatus === 'queued' || activeStatus === 'running') {
      return;
    }

    if (!activeCode.trim()) {
      setResults((prev) => ({
        ...prev,
        [activeLang]: createClientErrorResult(
          activeLang,
          'error: source file is empty. Write some code before running.'
        ),
      }));
      setStatuses((prev) => ({ ...prev, [activeLang]: 'error' }));
      setActiveJobIds((prev) => ({ ...prev, [activeLang]: null }));
      return;
    }

    abortLanguageRequest(activeLang);
    const controller = new AbortController();
    abortControllersRef.current[activeLang] = controller;

    setStatuses((prev) => ({ ...prev, [activeLang]: 'queued' }));
    setResults((prev) => ({ ...prev, [activeLang]: null }));
    setActiveJobIds((prev) => ({ ...prev, [activeLang]: null }));

    void (async () => {
      let submittedJobId: string | undefined;
      try {
        const queued = await submitExecution(
          {
            language: activeLang,
            code: activeCode,
            roomId,
          },
          controller.signal
        );
        submittedJobId = queued.jobId;
        setActiveJobIds((prev) => ({ ...prev, [activeLang]: queued.jobId }));

        const finalPayload = await pollExecutionResult(queued.jobId, {
          signal: controller.signal,
          onStatusChange: (nextStatus) => {
            setStatuses((prev) => ({ ...prev, [activeLang]: nextStatus }));
          },
        });

        if (finalPayload.result) {
          setResults((prev) => ({
            ...prev,
            [activeLang]: {
              ...finalPayload.result!,
              jobId: finalPayload.jobId,
            },
          }));
          setStatuses((prev) => ({
            ...prev,
            [activeLang]: finalPayload.status,
          }));
        } else {
          setResults((prev) => ({
            ...prev,
            [activeLang]: createClientErrorResult(
              activeLang,
              finalPayload.error ?? 'Execution finished without output.',
              finalPayload.jobId
            ),
          }));
          setStatuses((prev) => ({ ...prev, [activeLang]: 'error' }));
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        const message =
          error instanceof Error
            ? error.message
            : 'Unexpected error submitting code for execution.';
        setResults((prev) => ({
          ...prev,
          [activeLang]: createClientErrorResult(activeLang, message, submittedJobId),
        }));
        setStatuses((prev) => ({ ...prev, [activeLang]: 'error' }));
      } finally {
        if (abortControllersRef.current[activeLang] === controller) {
          abortControllersRef.current[activeLang] = null;
        }
      }
    })();
  }, [language, getText, statuses, roomId, abortLanguageRequest]);

  const handleReset = useCallback(() => {
    abortLanguageRequest(language);
    resetLanguageContent(language, DEFAULT_SNIPPETS[language]);
    setStatuses((prev) => ({ ...prev, [language]: 'idle' }));
    setResults((prev) => ({ ...prev, [language]: null }));
    setActiveJobIds((prev) => ({ ...prev, [language]: null }));
  }, [language, abortLanguageRequest, resetLanguageContent]);

  const handleClearOutput = useCallback(() => {
    setResults((prev) => ({ ...prev, [language]: null }));
    setStatuses((prev) => ({ ...prev, [language]: 'idle' }));
    setActiveJobIds((prev) => ({ ...prev, [language]: null }));
  }, [language]);

  const handleDividerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(true);
    const onPointerMove = (moveEvent: PointerEvent) => {
      const container = workspaceRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const nextPct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      setEditorWidthPct(Math.min(78, Math.max(35, nextPct)));
    };
    const onPointerUp = () => {
      setIsDragging(false);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0b0e14]">
      <TopBar
        roomId={roomId}
        language={language}
        onLanguageChange={setLanguage}
        onRun={handleRun}
        onReset={handleReset}
        isRunning={isRunning}
        executionStatus={currentStatus}
        users={users}
        connectionStatus={connectionStatus}
        localUserName={localUser.name}
        onRenameLocalUser={renameLocalUser}
      />

      <div
        ref={workspaceRef}
        className="flex min-h-0 flex-1 flex-col lg:flex-row"
      >
        <div
          className={`flex min-h-[55%] min-w-0 flex-1 flex-col lg:min-h-0 lg:flex-none ${isDragging ? 'pointer-events-none select-none' : ''
            }`}
          style={{ flexBasis: `${editorWidthPct}%` }}
        >
          <CodeEditor
            roomId={roomId}
            language={language}
            yText={activeYText}
            awareness={awareness}
            users={users}
            connectionStatus={connectionStatus}
            isSynced={isSynced}
            onRunShortcut={handleRun}
          />
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize editor and output panels"
          onPointerDown={handleDividerPointerDown}
          className="hidden w-1.5 shrink-0 cursor-col-resize items-center justify-center border-x border-slate-800/80 bg-[#0f141d] transition hover:bg-sky-500/30 lg:flex"
        >
          <span className="h-8 w-0.5 rounded-full bg-slate-700" />
        </div>

        <div className="flex min-h-[35%] min-w-0 flex-1 flex-col border-t border-slate-800/90 lg:min-h-0 lg:border-t-0">
          <OutputPanel
            status={currentStatus}
            result={currentResult}
            activeJobId={currentJobId}
            onClear={handleClearOutput}
          />
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/room/:roomId" element={<RoomPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
