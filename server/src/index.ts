import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { createExecutionQueue } from './queue/executionQueue.js';
import { createExecuteRouter } from './routes/execute.js';
import { attachYjsWebSocketServer } from './ws/yjsServer.js';

const PORT = Number.parseInt(process.env.PORT ?? '3001', 10);
const HOST = process.env.HOST ?? '0.0.0.0';
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN ?? 'http://localhost:5173';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

const app = express();
app.use(
  cors({
    origin: CLIENT_ORIGIN.split(',').map((origin) => origin.trim()),
    credentials: true,
  })
);
app.use(express.json({ limit: '256kb' }));

const httpServer = http.createServer(app);
const yjsServer = attachYjsWebSocketServer(httpServer, { redisUrl: REDIS_URL });
const executionQueue = createExecutionQueue();

app.use('/api', createExecuteRouter(executionQueue));

app.get('/api/health', (_req, res) => {
  const stats = yjsServer.getRoomStats();
  res.json({
    status: 'ok',
    service: 'collab-ide-server',
    instanceId: yjsServer.instanceId,
    uptimeSeconds: Math.floor(process.uptime()),
    redis: executionQueue.isRedisReady() ? 'connected' : 'disconnected',
    redisPubSub: yjsServer.isRedisSyncReady() ? 'connected' : 'disconnected',
    ws: stats,
  });
});

app.get('/api/rooms/:roomId/presence', (req, res) => {
  const { roomId } = req.params;
  const stats = yjsServer.getRoomStats();
  const room = stats.rooms.find((entry) => entry.roomId === roomId);
  res.json({
    roomId,
    connections: room?.connections ?? 0,
  });
});

httpServer.listen(PORT, HOST, () => {
  console.log(`[server] Listening on http://${HOST}:${PORT}`);
  console.log(`[server] Yjs WebSocket endpoint ready at ws://${HOST}:${PORT}/ws/:roomId`);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[server] Received ${signal}, closing gracefully...`);
  try {
    await yjsServer.close();
    await executionQueue.close();
    httpServer.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
    });
    console.log('[server] Shutdown complete.');
    process.exit(0);
  } catch (error) {
    console.error('[server] Error during shutdown:', error);
    process.exit(1);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
