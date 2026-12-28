import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Redis } from 'ioredis';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket, WebSocketServer } from 'ws';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

const PUBSUB_KIND_DOC_UPDATE = 0;
const PUBSUB_KIND_AWARENESS_UPDATE = 1;
const PUBSUB_KIND_SYNC_REQUEST = 2;
const PUBSUB_KIND_SYNC_RESPONSE = 3;

const PUBSUB_CHANNEL_PREFIX = 'collab:yjs:room:';
const REDIS_ORIGIN = Symbol('redis-pubsub-origin');

const WS_PATH_PREFIX = '/ws';
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 30_000;
const ROOM_GC_DELAY_MS = 60_000;
const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

interface TrackedSocket extends WebSocket {
  isAlive: boolean;
}

interface RoomState {
  name: string;
  channel: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  clients: Map<TrackedSocket, Set<number>>;
  gcTimer: NodeJS.Timeout | null;
}

interface AwarenessChangeEvent {
  added: number[];
  updated: number[];
  removed: number[];
}

export interface PubSubTransport {
  subscribe: (channel: string) => Promise<void>;
  unsubscribe: (channel: string) => Promise<void>;
  publish: (channel: string, message: Buffer) => Promise<void>;
  onMessage: (handler: (channel: string, message: Buffer) => void) => void;
  isReady: () => boolean;
  close: () => Promise<void>;
}

export interface AttachYjsOptions {
  redisUrl?: string;
  instanceId?: string;
  transport?: PubSubTransport;
}

export interface YjsServerHandle {
  wss: WebSocketServer;
  instanceId: string;
  getRoomStats: () => {
    activeRooms: number;
    totalConnections: number;
    rooms: Array<{ roomId: string; connections: number }>;
  };
  isRedisSyncReady: () => boolean;
  close: () => Promise<void>;
}

function sendBinary(socket: WebSocket, message: Uint8Array): void {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }
  socket.send(message, (error) => {
    if (error && socket.readyState === WebSocket.OPEN) {
      socket.terminate();
    }
  });
}

function extractRoomId(requestUrl: string | undefined): string | null {
  if (!requestUrl) {
    return null;
  }
  let pathname: string;
  try {
    pathname = new URL(requestUrl, 'http://localhost').pathname;
  } catch {
    return null;
  }

  if (pathname === WS_PATH_PREFIX || pathname === `${WS_PATH_PREFIX}/`) {
    return null;
  }
  if (!pathname.startsWith(`${WS_PATH_PREFIX}/`)) {
    return null;
  }

  const rawSegment = pathname.slice(WS_PATH_PREFIX.length + 1);
  if (rawSegment.includes('/')) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return null;
  }

  if (!ROOM_ID_PATTERN.test(decoded)) {
    return null;
  }

  return decoded;
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  socket.write(
    `HTTP/1.1 ${statusCode} ${reason}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: text/plain\r\n' +
      `Content-Length: ${Buffer.byteLength(reason)}\r\n` +
      '\r\n' +
      reason
  );
  socket.destroy();
}

function encodePubSubEnvelope(
  originInstanceId: string,
  kind: number,
  payload: Uint8Array
): Buffer {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, originInstanceId);
  encoding.writeVarUint(encoder, kind);
  encoding.writeVarUint8Array(encoder, payload);
  return Buffer.from(encoding.toUint8Array(encoder));
}

function decodePubSubEnvelope(raw: Buffer): {
  originInstanceId: string;
  kind: number;
  payload: Uint8Array;
} {
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const decoder = decoding.createDecoder(bytes);
  const originInstanceId = decoding.readVarString(decoder);
  const kind = decoding.readVarUint(decoder);
  const payload = decoding.readVarUint8Array(decoder);
  return { originInstanceId, kind, payload };
}

export function createRedisPubSubTransport(redisUrl: string): PubSubTransport {
  const activeChannels = new Set<string>();
  let messageHandler: ((channel: string, message: Buffer) => void) | null = null;

  const createClient = (role: 'pub' | 'sub') => {
    const client = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      enableOfflineQueue: false,
      connectTimeout: 5_000,
      retryStrategy: (times) => Math.min(times * 250, 3_000),
    });
    client.on('error', (error) => {
      console.error(`[yjs-redis:${role}] Connection error: ${error.message}`);
    });
    client.on('ready', () => {
      console.log(`[yjs-redis:${role}] Connected to Redis at ${redisUrl}`);
    });
    return client;
  };

  const pubClient = createClient('pub');
  const subClient = createClient('sub');

  subClient.on('ready', () => {
    if (activeChannels.size > 0) {
      subClient.subscribe(...Array.from(activeChannels)).catch((error: Error) => {
        console.error(`[yjs-redis:sub] Re-subscribe failed: ${error.message}`);
      });
    }
  });

  subClient.on('messageBuffer', (channelBuf: Buffer, messageBuf: Buffer) => {
    if (!messageHandler) {
      return;
    }
    messageHandler(channelBuf.toString('utf8'), messageBuf);
  });

  return {
    async subscribe(channel: string) {
      activeChannels.add(channel);
      if (subClient.status === 'ready') {
        await subClient.subscribe(channel);
      }
    },
    async unsubscribe(channel: string) {
      activeChannels.delete(channel);
      if (subClient.status === 'ready') {
        await subClient.unsubscribe(channel);
      }
    },
    async publish(channel: string, message: Buffer) {
      if (pubClient.status !== 'ready') {
        return;
      }
      await pubClient.publish(channel, message);
    },
    onMessage(handler) {
      messageHandler = handler;
    },
    isReady() {
      return pubClient.status === 'ready' && subClient.status === 'ready';
    },
    async close() {
      if (activeChannels.size > 0 && subClient.status === 'ready') {
        await subClient.unsubscribe(...Array.from(activeChannels)).catch(() => {});
      }
      activeChannels.clear();
      await Promise.all([
        pubClient.quit().catch(() => pubClient.disconnect()),
        subClient.quit().catch(() => subClient.disconnect()),
      ]);
    },
  };
}

export function attachYjsWebSocketServer(
  httpServer: HttpServer,
  options: AttachYjsOptions = {}
): YjsServerHandle {
  const instanceId = options.instanceId ?? randomUUID();
  const rooms = new Map<string, RoomState>();
  const channelToRoom = new Map<string, RoomState>();
  const transport =
    options.transport ??
    (options.redisUrl ? createRedisPubSubTransport(options.redisUrl) : null);

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
  });

  function broadcastToRoom(room: RoomState, message: Uint8Array, exclude?: WebSocket): void {
    for (const client of room.clients.keys()) {
      if (client !== exclude) {
        sendBinary(client, message);
      }
    }
  }

  function publishToCluster(room: RoomState, kind: number, payload: Uint8Array): void {
    if (!transport || !transport.isReady()) {
      return;
    }
    const envelope = encodePubSubEnvelope(instanceId, kind, payload);
    transport.publish(room.channel, envelope).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[yjs] Redis publish failed for room "${room.name}": ${message}`);
    });
  }

  if (transport) {
    transport.onMessage((channel, rawMessage) => {
      const room = channelToRoom.get(channel);
      if (!room) {
        return;
      }

      try {
        const { originInstanceId, kind, payload } = decodePubSubEnvelope(rawMessage);
        if (originInstanceId === instanceId) {
          return;
        }

        if (kind === PUBSUB_KIND_DOC_UPDATE || kind === PUBSUB_KIND_SYNC_RESPONSE) {
          Y.applyUpdate(room.doc, payload, REDIS_ORIGIN);
          return;
        }

        if (kind === PUBSUB_KIND_AWARENESS_UPDATE) {
          awarenessProtocol.applyAwarenessUpdate(room.awareness, payload, REDIS_ORIGIN);
          return;
        }

        if (kind === PUBSUB_KIND_SYNC_REQUEST) {
          // Respond with any document diff missing on the newly joined peer instance.
          const diff = Y.encodeStateAsUpdate(room.doc, payload);
          if (diff.byteLength > 2) {
            publishToCluster(room, PUBSUB_KIND_SYNC_RESPONSE, diff);
          }
          const awarenessClients = Array.from(room.awareness.getStates().keys());
          if (awarenessClients.length > 0) {
            const encodedAwareness = awarenessProtocol.encodeAwarenessUpdate(
              room.awareness,
              awarenessClients
            );
            publishToCluster(room, PUBSUB_KIND_AWARENESS_UPDATE, encodedAwareness);
          }
        }
      } catch (error) {
        console.error(`[yjs] Failed to process Redis Pub/Sub message on ${channel}:`, error);
      }
    });
  }

  function getOrCreateRoom(roomName: string): RoomState {
    const existing = rooms.get(roomName);
    if (existing) {
      if (existing.gcTimer) {
        clearTimeout(existing.gcTimer);
        existing.gcTimer = null;
      }
      return existing;
    }

    const channel = `${PUBSUB_CHANNEL_PREFIX}${roomName}`;
    const doc = new Y.Doc();
    doc.gc = true;
    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState(null);

    const room: RoomState = {
      name: roomName,
      channel,
      doc,
      awareness,
      clients: new Map(),
      gcTimer: null,
    };

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const exclude = origin instanceof WebSocket ? origin : undefined;
      broadcastToRoom(room, encoding.toUint8Array(encoder), exclude);

      if (origin !== REDIS_ORIGIN) {
        publishToCluster(room, PUBSUB_KIND_DOC_UPDATE, update);
      }
    });

    awareness.on('update', (changes: AwarenessChangeEvent, origin: unknown) => {
      const changedClients = changes.added.concat(changes.updated, changes.removed);
      if (origin && room.clients.has(origin as TrackedSocket)) {
        const controlledIds = room.clients.get(origin as TrackedSocket);
        if (controlledIds) {
          for (const clientId of changes.added) {
            controlledIds.add(clientId);
          }
          for (const clientId of changes.removed) {
            controlledIds.delete(clientId);
          }
        }
      }

      const encodedAwareness = awarenessProtocol.encodeAwarenessUpdate(
        awareness,
        changedClients
      );
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(encoder, encodedAwareness);
      const exclude = origin instanceof WebSocket ? origin : undefined;
      broadcastToRoom(room, encoding.toUint8Array(encoder), exclude);

      if (origin !== REDIS_ORIGIN) {
        publishToCluster(room, PUBSUB_KIND_AWARENESS_UPDATE, encodedAwareness);
      }
    });

    rooms.set(roomName, room);
    channelToRoom.set(channel, room);

    if (transport) {
      transport
        .subscribe(channel)
        .then(() => {
          if (rooms.get(roomName) !== room) {
            return;
          }
          // Request current document state from peer instances holding this room.
          const stateVector = Y.encodeStateVector(doc);
          publishToCluster(room, PUBSUB_KIND_SYNC_REQUEST, stateVector);
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[yjs] Failed to subscribe to ${channel}: ${message}`);
        });
    }

    console.log(
      `[yjs:${instanceId.slice(0, 8)}] Created room "${roomName}" (active rooms: ${rooms.size})`
    );
    return room;
  }

  function scheduleRoomCleanup(room: RoomState): void {
    if (room.clients.size > 0 || room.gcTimer) {
      return;
    }
    room.gcTimer = setTimeout(() => {
      if (room.clients.size > 0) {
        return;
      }
      if (transport) {
        transport.unsubscribe(room.channel).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[yjs] Failed to unsubscribe from ${room.channel}: ${message}`);
        });
      }
      room.awareness.destroy();
      room.doc.destroy();
      channelToRoom.delete(room.channel);
      rooms.delete(room.name);
      console.log(
        `[yjs:${instanceId.slice(0, 8)}] Destroyed idle room "${room.name}" (active rooms: ${rooms.size})`
      );
    }, ROOM_GC_DELAY_MS);
  }

  function handleIncomingMessage(
    socket: TrackedSocket,
    room: RoomState,
    rawData: Uint8Array
  ): void {
    try {
      const decoder = decoding.createDecoder(rawData);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, room.doc, socket);
        if (encoding.length(encoder) > 1) {
          sendBinary(socket, encoding.toUint8Array(encoder));
        }
        return;
      }

      if (messageType === MESSAGE_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(room.awareness, update, socket);
      }
    } catch (error) {
      console.error(`[yjs] Malformed message in room "${room.name}":`, error);
      socket.close(1003, 'Malformed Yjs protocol message');
    }
  }

  function registerConnection(socket: TrackedSocket, roomName: string): void {
    const room = getOrCreateRoom(roomName);
    socket.binaryType = 'arraybuffer';
    socket.isAlive = true;
    room.clients.set(socket, new Set<number>());

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', (data, isBinary) => {
      if (!isBinary) {
        return;
      }
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : Array.isArray(data)
            ? new Uint8Array(Buffer.concat(data))
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      handleIncomingMessage(socket, room, bytes);
    });

    const cleanup = () => {
      const controlledIds = room.clients.get(socket);
      if (!controlledIds) {
        return;
      }
      room.clients.delete(socket);
      if (controlledIds.size > 0) {
        awarenessProtocol.removeAwarenessStates(
          room.awareness,
          Array.from(controlledIds),
          null
        );
      }
      scheduleRoomCleanup(room);
    };

    socket.on('close', cleanup);
    socket.on('error', (error) => {
      console.error(`[yjs] Socket error in room "${room.name}":`, error.message);
      cleanup();
    });

    // Send Sync Step 1 so the client replies with missing document updates.
    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, room.doc);
    sendBinary(socket, encoding.toUint8Array(syncEncoder));

    // Send currently active awareness states (cursors, selections, users).
    const awarenessStates = room.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          room.awareness,
          Array.from(awarenessStates.keys())
        )
      );
      sendBinary(socket, encoding.toUint8Array(awarenessEncoder));
    }
  }

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const urlPath = request.url ?? '';
    if (!urlPath.startsWith(WS_PATH_PREFIX)) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const roomId = extractRoomId(urlPath);
    if (!roomId) {
      rejectUpgrade(socket, 400, 'Invalid room ID');
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      registerConnection(ws as TrackedSocket, roomId);
    });
  };

  httpServer.on('upgrade', handleUpgrade);

  const heartbeatTimer = setInterval(() => {
    for (const room of rooms.values()) {
      for (const socket of room.clients.keys()) {
        if (!socket.isAlive) {
          socket.terminate();
          continue;
        }
        socket.isAlive = false;
        socket.ping();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  return {
    wss,
    instanceId,
    getRoomStats: () => {
      let totalConnections = 0;
      const roomList: Array<{ roomId: string; connections: number }> = [];
      for (const [roomId, room] of rooms.entries()) {
        const connections = room.clients.size;
        totalConnections += connections;
        roomList.push({ roomId, connections });
      }
      return {
        activeRooms: rooms.size,
        totalConnections,
        rooms: roomList,
      };
    },
    isRedisSyncReady: () => (transport ? transport.isReady() : false),
    close: async () => {
      clearInterval(heartbeatTimer);
      httpServer.off('upgrade', handleUpgrade);

      for (const room of rooms.values()) {
        if (room.gcTimer) {
          clearTimeout(room.gcTimer);
          room.gcTimer = null;
        }
        for (const socket of room.clients.keys()) {
          socket.close(1001, 'Server shutting down');
        }
        room.awareness.destroy();
        room.doc.destroy();
      }
      channelToRoom.clear();
      rooms.clear();

      if (transport) {
        await transport.close();
      }

      await new Promise<void>((resolve, reject) => {
        wss.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
