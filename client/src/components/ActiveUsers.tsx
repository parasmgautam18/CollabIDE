import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, X } from 'lucide-react';
import type { CollabUser, ConnectionStatus } from '../hooks/useCollabRoom';

interface ActiveUsersProps {
  users: CollabUser[];
  connectionStatus: ConnectionStatus;
  localName: string;
  onRenameLocalUser: (nextName: string) => void;
}

const MAX_VISIBLE_AVATARS = 4;

const CONNECTION_INDICATOR: Record<
  ConnectionStatus,
  { label: string; dotClass: string }
> = {
  connected: {
    label: 'Live sync connected',
    dotClass: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]',
  },
  connecting: {
    label: 'Connecting to sync server...',
    dotClass: 'bg-amber-400 animate-pulse',
  },
  disconnected: {
    label: 'Disconnected — retrying...',
    dotClass: 'bg-rose-400',
  },
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function ActiveUsers({
  users,
  connectionStatus,
  localName,
  onRenameLocalUser,
}: ActiveUsersProps) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(localName);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraftName(localName);
  }, [localName]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();

    const handleClickOutside = (event: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setEditing(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setEditing(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [editing]);

  const indicator = CONNECTION_INDICATOR[connectionStatus];
  const visibleUsers = users.slice(0, MAX_VISIBLE_AVATARS);
  const overflowUsers = users.slice(MAX_VISIBLE_AVATARS);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (trimmed) {
      onRenameLocalUser(trimmed);
    }
    setEditing(false);
  }

  return (
    <div ref={popoverRef} className="relative flex items-center gap-2.5">
      <div
        className="flex items-center gap-1.5 rounded-full border border-slate-800 bg-[#0b0e14] px-2.5 py-1"
        title={indicator.label}
      >
        <span className={`h-2 w-2 rounded-full ${indicator.dotClass}`} />
        <span className="hidden text-[11px] font-medium text-slate-300 xl:inline">
          {connectionStatus === 'connected'
            ? `${users.length || 1} online`
            : connectionStatus === 'connecting'
              ? 'Syncing'
              : 'Offline'}
        </span>
      </div>

      {visibleUsers.length > 0 && (
        <div className="flex items-center -space-x-2">
          {visibleUsers.map((user) => {
            const langTag = user.language === 'cpp' ? 'C++' : 'Py';
            const title = user.isLocal
              ? `${user.name} (You · ${langTag}) — click to rename`
              : `${user.name} (${langTag})`;

            return (
              <button
                key={user.clientId}
                type="button"
                onClick={user.isLocal ? () => setEditing((prev) => !prev) : undefined}
                title={title}
                aria-label={title}
                style={{
                  backgroundColor: user.color,
                  boxShadow: user.isLocal ? `0 0 0 2px #0f141d, 0 0 0 3.5px ${user.color}` : '0 0 0 2px #0f141d',
                }}
                className={`relative flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-bold text-slate-950 transition ${
                  user.isLocal
                    ? 'z-20 cursor-pointer hover:scale-105'
                    : 'z-10 cursor-default hover:z-30 hover:scale-105'
                }`}
              >
                {getInitials(user.name)}
              </button>
            );
          })}

          {overflowUsers.length > 0 && (
            <div
              className="z-10 flex h-7 w-7 items-center justify-center rounded-full bg-slate-800 text-[10px] font-semibold text-slate-200 ring-2 ring-[#0f141d]"
              title={overflowUsers.map((user) => user.name).join(', ')}
            >
              +{overflowUsers.length}
            </div>
          )}
        </div>
      )}

      {editing && (
        <form
          onSubmit={handleSubmit}
          className="absolute right-0 top-10 z-50 w-60 rounded-xl border border-slate-700/90 bg-[#111827] p-3 shadow-2xl shadow-black/50"
        >
          <div className="mb-2 flex items-center justify-between">
            <label
              htmlFor="collab-display-name"
              className="text-[11px] font-semibold text-slate-300"
            >
              Your cursor name
            </label>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded p-0.5 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
              aria-label="Cancel rename"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex gap-1.5">
            <input
              id="collab-display-name"
              ref={inputRef}
              type="text"
              maxLength={32}
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500/60 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
            <button
              type="submit"
              disabled={!draftName.trim()}
              className="flex items-center justify-center rounded-lg bg-sky-500 px-2.5 text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
              aria-label="Save name"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
