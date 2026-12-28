import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export type SupportedLanguage = 'cpp' | 'python';

export interface ExecutionJobData {
  language: SupportedLanguage;
  code: string;
  roomId?: string;
  submittedAt: string;
}

export interface ExecutionJobResult {
  status: 'completed' | 'error' | 'timeout';
  stdout: string;
  stderr: string;
  exitCode: number;
  executionTimeMs: number;
  timedOut: boolean;
  truncated: boolean;
  language: SupportedLanguage;
}

export interface ExecutionStatusPayload {
  jobId: string;
  status: 'queued' | 'running' | 'completed' | 'error' | 'timeout';
  result?: ExecutionJobResult & { completedAt: string };
  error?: string;
}

export const EXECUTION_QUEUE_NAME =
  process.env.EXECUTION_QUEUE_NAME ?? 'code-execution';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const JOB_RETENTION_SECONDS = 300;
const JOB_RETENTION_COUNT = 500;

export interface ExecutionQueueHandle {
  queue: Queue<ExecutionJobData, ExecutionJobResult>;
  connection: Redis;
  enqueueExecution: (
    data: Omit<ExecutionJobData, 'submittedAt'>
  ) => Promise<{ jobId: string; status: 'queued'; submittedAt: string }>;
  getExecutionStatus: (jobId: string) => Promise<ExecutionStatusPayload | null>;
  isRedisReady: () => boolean;
  close: () => Promise<void>;
}

export function createExecutionQueue(): ExecutionQueueHandle {
  const connection = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    enableOfflineQueue: false,
    connectTimeout: 5_000,
    retryStrategy: (times) => Math.min(times * 250, 3_000),
  });

  connection.on('error', (error) => {
    console.error(`[queue] Redis connection error: ${error.message}`);
  });

  connection.on('ready', () => {
    console.log(`[queue] Connected to Redis at ${REDIS_URL}`);
  });

  const queue = new Queue<ExecutionJobData, ExecutionJobResult>(
    EXECUTION_QUEUE_NAME,
    {
      connection,
      defaultJobOptions: {
        // Untrusted user code must not be automatically retried on timeout/error.
        attempts: 1,
        removeOnComplete: {
          age: JOB_RETENTION_SECONDS,
          count: JOB_RETENTION_COUNT,
        },
        removeOnFail: {
          age: JOB_RETENTION_SECONDS,
          count: JOB_RETENTION_COUNT,
        },
      },
    }
  );

  queue.on('error', (error) => {
    console.error(`[queue] BullMQ queue error: ${error.message}`);
  });

  async function enqueueExecution(
    data: Omit<ExecutionJobData, 'submittedAt'>
  ): Promise<{ jobId: string; status: 'queued'; submittedAt: string }> {
    const jobId = `job-${randomUUID()}`;
    const submittedAt = new Date().toISOString();

    await queue.add('execute', { ...data, submittedAt }, { jobId });

    return {
      jobId,
      status: 'queued',
      submittedAt,
    };
  }

  async function getExecutionStatus(
    jobId: string
  ): Promise<ExecutionStatusPayload | null> {
    const job = await queue.getJob(jobId);
    if (!job) {
      return null;
    }

    const state = await job.getState();

    if (
      state === 'waiting' ||
      state === 'delayed' ||
      state === 'prioritized' ||
      state === 'waiting-children'
    ) {
      return { jobId, status: 'queued' };
    }

    if (state === 'active') {
      return { jobId, status: 'running' };
    }

    if (state === 'completed') {
      const returnValue = job.returnvalue;
      const completedAt = new Date(job.finishedOn ?? Date.now()).toLocaleTimeString(
        [],
        {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }
      );

      if (!returnValue) {
        return {
          jobId,
          status: 'error',
          error: 'Execution finished without returning a result payload.',
        };
      }

      return {
        jobId,
        status: returnValue.status,
        result: {
          ...returnValue,
          completedAt,
        },
      };
    }

    if (state === 'failed') {
      const completedAt = new Date(job.finishedOn ?? Date.now()).toLocaleTimeString(
        [],
        {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }
      );
      return {
        jobId,
        status: 'error',
        result: {
          status: 'error',
          stdout: '',
          stderr: job.failedReason || 'Execution job failed in worker.',
          exitCode: -1,
          executionTimeMs: 0,
          timedOut: false,
          truncated: false,
          language: job.data.language,
          completedAt,
        },
      };
    }

    return { jobId, status: 'queued' };
  }

  return {
    queue,
    connection,
    enqueueExecution,
    getExecutionStatus,
    isRedisReady: () => connection.status === 'ready',
    close: async () => {
      await queue.close();
      await connection.quit().catch(() => {
        connection.disconnect();
      });
    },
  };
}
