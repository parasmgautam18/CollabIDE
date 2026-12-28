import { Router, type Request, type Response } from 'express';
import type {
  ExecutionQueueHandle,
  SupportedLanguage,
} from '../queue/executionQueue.js';

const MAX_CODE_BYTES = 128 * 1024;
const JOB_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;

interface RateBucket {
  count: number;
  resetAt: number;
}

function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return value === 'cpp' || value === 'python';
}

function createRateLimiter() {
  const buckets = new Map<string, RateBucket>();

  return (ip: string): { allowed: boolean; retryAfterSeconds: number } => {
    const now = Date.now();
    const existing = buckets.get(ip);

    if (!existing || now >= existing.resetAt) {
      if (buckets.size > 10_000) {
        for (const [key, bucket] of buckets.entries()) {
          if (now >= bucket.resetAt) {
            buckets.delete(key);
          }
        }
      }
      buckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (existing.count >= RATE_LIMIT_MAX_REQUESTS) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

export function createExecuteRouter(executionQueue: ExecutionQueueHandle): Router {
  const router = Router();
  const checkRateLimit = createRateLimiter();

  router.post('/execute', async (req: Request, res: Response) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = checkRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({
        error: `Rate limit exceeded. Try again in ${limit.retryAfterSeconds}s.`,
      });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const language = body?.language;
    const code = body?.code;
    const roomId = body?.roomId;

    if (!isSupportedLanguage(language)) {
      res.status(400).json({
        error: 'Invalid language. Supported values are "cpp" and "python".',
      });
      return;
    }

    if (typeof code !== 'string') {
      res.status(400).json({
        error: 'Field "code" must be a string.',
      });
      return;
    }

    if (code.trim().length === 0) {
      res.status(400).json({
        error: 'Source code cannot be empty.',
      });
      return;
    }

    if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
      res.status(413).json({
        error: `Source code exceeds the maximum allowed size (${MAX_CODE_BYTES} bytes).`,
      });
      return;
    }

    let validatedRoomId: string | undefined;
    if (roomId !== undefined) {
      if (typeof roomId !== 'string' || !ROOM_ID_PATTERN.test(roomId)) {
        res.status(400).json({
          error: 'Invalid "roomId" format.',
        });
        return;
      }
      validatedRoomId = roomId;
    }

    if (!executionQueue.isRedisReady()) {
      res.status(503).json({
        error:
          'Execution queue is temporarily unavailable (Redis is not connected). Start Redis with docker compose up -d.',
      });
      return;
    }

    try {
      const queued = await executionQueue.enqueueExecution({
        language,
        code,
        roomId: validatedRoomId,
      });
      res.status(202).json(queued);
    } catch (error) {
      console.error('[execute] Failed to enqueue job:', error);
      res.status(503).json({
        error: 'Failed to enqueue execution job. Please verify Redis is running.',
      });
    }
  });

  router.get('/status/:jobId', async (req: Request, res: Response) => {
    const { jobId } = req.params;
    if (!JOB_ID_PATTERN.test(jobId)) {
      res.status(400).json({
        error: 'Invalid job ID format.',
      });
      return;
    }

    if (!executionQueue.isRedisReady()) {
      res.status(503).json({
        error: 'Execution queue is temporarily unavailable (Redis is not connected).',
      });
      return;
    }

    try {
      const status = await executionQueue.getExecutionStatus(jobId);
      if (!status) {
        res.status(404).json({
          error: 'Execution job not found or expired.',
        });
        return;
      }
      res.json(status);
    } catch (error) {
      console.error(`[execute] Failed to fetch status for ${jobId}:`, error);
      res.status(503).json({
        error: 'Failed to query job status.',
      });
    }
  });

  return router;
}
