import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import {
  runInSandbox,
  type SandboxExecutionResult,
} from './sandbox/dockerRunner.js';
import type { SupportedLanguage } from './sandbox/languageConfig.js';

export interface ExecutionJobData {
  language: SupportedLanguage;
  code: string;
  roomId?: string;
  submittedAt: string;
}

const EXECUTION_QUEUE_NAME =
  process.env.EXECUTION_QUEUE_NAME ?? 'code-execution';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const WORKER_CONCURRENCY = Math.max(
  1,
  Number.parseInt(process.env.WORKER_CONCURRENCY ?? '2', 10) || 2
);

function parseLanguage(value: string | undefined): SupportedLanguage {
  if (value === 'cpp' || value === 'python') {
    return value;
  }
  throw new Error(
    'Usage: node dist/index.js --local <cpp|python> [path-to-source-file]'
  );
}

async function runLocalCli(): Promise<void> {
  const language = parseLanguage(process.argv[3]);
  const filePath = process.argv[4];
  const code = filePath
    ? await readFile(filePath, 'utf8')
    : language === 'cpp'
      ? '#include <iostream>\nint main() { std::cout << "Hello from C++ sandbox!\\n"; return 0; }\n'
      : 'print("Hello from Python sandbox!")\n';

  const result = await runInSandbox({ language, code });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'completed') {
    process.exitCode = 1;
  }
}

async function startWorker(): Promise<void> {
  // BullMQ workers require maxRetriesPerRequest: null for blocking Redis commands.
  const connection = new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy: (times) => Math.min(times * 250, 3_000),
  });

  connection.on('error', (error) => {
    console.error(`[worker] Redis connection error: ${error.message}`);
  });

  connection.on('ready', () => {
    console.log(`[worker] Connected to Redis at ${REDIS_URL}`);
  });

  const worker = new Worker<ExecutionJobData, SandboxExecutionResult>(
    EXECUTION_QUEUE_NAME,
    async (job: Job<ExecutionJobData, SandboxExecutionResult>) => {
      const { language, code } = job.data;
      const jobId = job.id ?? 'unknown';
      console.log(
        `[worker] Executing job ${jobId} (${language}, ${Buffer.byteLength(code, 'utf8')} bytes)`
      );

      const result = await runInSandbox({
        language,
        code,
        jobId,
      });

      console.log(
        `[worker] Finished job ${jobId}: status=${result.status} exit=${result.exitCode} time=${result.executionTimeMs}ms`
      );
      return result;
    },
    {
      connection,
      concurrency: WORKER_CONCURRENCY,
      // Covers 15s C++ compile + 5s execute + container kill grace without stalled-job recovery.
      lockDuration: 35_000,
    }
  );

  worker.on('failed', (job, error) => {
    console.error(
      `[worker] Job ${job?.id ?? 'unknown'} failed unexpectedly:`,
      error.message
    );
  });

  worker.on('error', (error) => {
    console.error(`[worker] Worker error: ${error.message}`);
  });

  console.log(
    `[worker] Listening on queue "${EXECUTION_QUEUE_NAME}" (concurrency: ${WORKER_CONCURRENCY})`
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worker] Received ${signal}, draining active jobs...`);
    try {
      await worker.close();
      await connection.quit().catch(() => {
        connection.disconnect();
      });
      console.log('[worker] Shutdown complete.');
      process.exit(0);
    } catch (error) {
      console.error('[worker] Error during shutdown:', error);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const entrypoint =
    process.argv[2] === '--local' ? runLocalCli() : startWorker();
  entrypoint.catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[worker] ${message}`);
    process.exit(1);
  });
}

export { runInSandbox } from './sandbox/dockerRunner.js';
export {
  getLanguageConfig,
  LANGUAGE_CONFIGS,
  type LanguageConfig,
  type SupportedLanguage,
} from './sandbox/languageConfig.js';
