import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import type { Language } from '../App';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface CollabUser {
  clientId: number;
  name: string;
  color: string;
  language: Language;
  isLocal: boolean;
}

interface LocalIdentity {
  name: string;
  color: string;
}

interface AwarenessState {
  user?: {
    name?: string;
    color?: string;
  };
  language?: Language;
}

const IDENTITY_STORAGE_KEY = 'collab-ide-tab-identity-v1';

const ADJECTIVES = [
  'Swift',
  'Calm',
  'Bright',
  'Amber',
  'Nimble',
  'Solar',
  'Crisp',
  'Lunar',
  'Clever',
  'Cobalt',
];

const ANIMALS = [
  'Fox',
  'Otter',
  'Falcon',
  'Lynx',
  'Badger',
  'Finch',
  'Panda',
  'Raven',
  'Tiger',
  'Crane',
];

const CURSOR_COLORS = [
  '#38bdf8',
  '#34d399',
  '#fbbf24',
  '#f472b6',
  '#a78bfa',
  '#fb923c',
  '#22d3ee',
  '#a3e635',
  '#f87171',
  '#818cf8',
];

function createRandomIdentity(): LocalIdentity {
  const adjective = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  const color = CURSOR_COLORS[Math.floor(Math.random() * CURSOR_COLORS.length)];
  return { name: `${adjective} ${animal}`, color };
}

function loadOrCreateTabIdentity(): LocalIdentity {
  try {
    const raw = window.sessionStorage.getItem(IDENTITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalIdentity>;
      if (typeof parsed.name === 'string' && typeof parsed.color === 'string') {
        const name = parsed.name.trim().slice(0, 32);
        if (name) {
          return { name, color: parsed.color };
        }
      }
    }
  } catch {
    // Ignore storage access errors and fall back to an in-memory identity.
  }

  const identity = createRandomIdentity();
  try {
    window.sessionStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return identity;
}

function persistTabIdentity(identity: LocalIdentity): void {
  try {
    window.sessionStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Ignore storage errors.
  }
}

function resolveWebSocketBaseUrl(): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  if (configured && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

function buildUserList(
  awareness: WebsocketProvider['awareness'],
  fallbackLanguage: Language
): CollabUser[] {
  const localId = awareness.clientID;
  const users: CollabUser[] = [];

  awareness.getStates().forEach((rawState, clientId) => {
    const state = rawState as AwarenessState | undefined;
    const rawName = state?.user?.name;
    const rawColor = state?.user?.color;
    if (typeof rawName !== 'string' || typeof rawColor !== 'string') {
      return;
    }
    const language: Language =
      state?.language === 'python' || state?.language === 'cpp'
        ? state.language
        : fallbackLanguage;

    users.push({
      clientId,
      name: rawName,
      color: rawColor,
      language,
      isLocal: clientId === localId,
    });
  });

  users.sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return users;
}

interface UseCollabRoomResult {
  yDoc: Y.Doc | null;
  awareness: WebsocketProvider['awareness'] | null;
  connectionStatus: ConnectionStatus;
  isSynced: boolean;
  users: CollabUser[];
  localUser: LocalIdentity;
  getText: (language: Language) => Y.Text | null;
  seedLanguageIfEmpty: (language: Language, snippet: string) => void;
  resetLanguageContent: (language: Language, snippet: string) => void;
  renameLocalUser: (nextName: string) => void;
}

export function useCollabRoom(
  roomId: string,
  activeLanguage: Language
): UseCollabRoomResult {
  const [localUser, setLocalUser] = useState<LocalIdentity>(() =>
    loadOrCreateTabIdentity()
  );
  const [session, setSession] = useState<{
    doc: Y.Doc;
    provider: WebsocketProvider;
  } | null>(null);
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>('connecting');
  const [isSynced, setIsSynced] = useState(false);
  const [users, setUsers] = useState<CollabUser[]>([]);

  const localUserRef = useRef(localUser);
  const activeLanguageRef = useRef(activeLanguage);

  useEffect(() => {
    localUserRef.current = localUser;
  }, [localUser]);

  useEffect(() => {
    activeLanguageRef.current = activeLanguage;
  }, [activeLanguage]);

  useEffect(() => {
    const doc = new Y.Doc();
    const wsBaseUrl = resolveWebSocketBaseUrl();
    const provider = new WebsocketProvider(
      wsBaseUrl,
      encodeURIComponent(roomId),
      doc,
      { connect: true }
    );

    const { awareness } = provider;

    setConnectionStatus('connecting');
    setIsSynced(false);
    setSession({ doc, provider });

    awareness.setLocalStateField('user', localUserRef.current);
    awareness.setLocalStateField('language', activeLanguageRef.current);

    const handleStatus = (event: { status: ConnectionStatus }) => {
      setConnectionStatus(event.status);
    };

    const handleSync = (synced: boolean) => {
      setIsSynced(synced);
    };

    const handleAwarenessChange = () => {
      setUsers(buildUserList(awareness, activeLanguageRef.current));
    };

    const handleBeforeUnload = () => {
      awareness.setLocalState(null);
    };

    provider.on('status', handleStatus);
    provider.on('sync', handleSync);
    awareness.on('change', handleAwarenessChange);
    window.addEventListener('beforeunload', handleBeforeUnload);

    handleAwarenessChange();

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      awareness.off('change', handleAwarenessChange);
      provider.off('sync', handleSync);
      provider.off('status', handleStatus);
      awareness.setLocalState(null);
      provider.disconnect();
      provider.destroy();
      doc.destroy();
      setSession(null);
      setIsSynced(false);
      setUsers([]);
      setConnectionStatus('disconnected');
    };
  }, [roomId]);

  useEffect(() => {
    if (!session) return;
    session.provider.awareness.setLocalStateField('language', activeLanguage);
  }, [session, activeLanguage]);

  useEffect(() => {
    if (!session) return;
    session.provider.awareness.setLocalStateField('user', localUser);
  }, [session, localUser]);

  const getText = useCallback(
    (language: Language): Y.Text | null => {
      if (!session) return null;
      return session.doc.getText(`code:${language}`);
    },
    [session]
  );

  const seedLanguageIfEmpty = useCallback(
    (language: Language, snippet: string) => {
      if (!session || !isSynced) return;
      const { doc } = session;
      const meta = doc.getMap<boolean>('meta');
      const seedKey = `seeded:${language}`;
      const yText = doc.getText(`code:${language}`);

      if (!meta.get(seedKey) && yText.length === 0) {
        doc.transact(() => {
          if (!meta.get(seedKey) && yText.length === 0) {
            meta.set(seedKey, true);
            yText.insert(0, snippet);
          }
        }, 'init-seed');
      }
    },
    [session, isSynced]
  );

  const resetLanguageContent = useCallback(
    (language: Language, snippet: string) => {
      if (!session) return;
      const { doc } = session;
      const meta = doc.getMap<boolean>('meta');
      const yText = doc.getText(`code:${language}`);
      doc.transact(() => {
        meta.set(`seeded:${language}`, true);
        if (yText.length > 0) {
          yText.delete(0, yText.length);
        }
        yText.insert(0, snippet);
      }, 'local-reset');
    },
    [session]
  );

  const renameLocalUser = useCallback((nextName: string) => {
    const cleaned = nextName.trim().slice(0, 32);
    if (!cleaned) return;
    setLocalUser((prev) => {
      const updated = { ...prev, name: cleaned };
      persistTabIdentity(updated);
      return updated;
    });
  }, []);

  return useMemo(
    () => ({
      yDoc: session?.doc ?? null,
      awareness: session?.provider.awareness ?? null,
      connectionStatus,
      isSynced,
      users,
      localUser,
      getText,
      seedLanguageIfEmpty,
      resetLanguageContent,
      renameLocalUser,
    }),
    [
      session,
      connectionStatus,
      isSynced,
      users,
      localUser,
      getText,
      seedLanguageIfEmpty,
      resetLanguageContent,
      renameLocalUser,
    ]
  );
}
