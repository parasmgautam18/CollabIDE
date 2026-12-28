import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { getLanguageConfig, type SupportedLanguage } from './languageConfig.js';

export const SANDBOX_LIMITS = {
  memory: '128m',
  memorySwap: '128m',
  cpus: '0.5',
  pidsLimit: '64',
  user: '10001:10001',
  nofile: '64:64',
  fsizeBytes: '10485760:10485760',
  maxTimeoutMs: 5_000,
  minTimeoutMs: 500,
  maxCodeBytes: 128 * 1024,
  maxOutputBytes: 64 * 1024,
  killGraceMs: 1_000,
} as const;

export type SandboxStatus = 'completed' | 'error' | 'timeout';

export interface SandboxExecutionRequest {
  language: SupportedLanguage;
  code: string;
  timeoutMs?: number;
  jobId?: string;
}

export interface SandboxExecutionResult {
  status: SandboxStatus;
  stdout: string;
  stderr: string;
  exitCode: number;
  executionTimeMs: number;
  timedOut: boolean;
  truncated: boolean;
  language: SupportedLanguage;
}

interface BoundedOutputBuffer {
  append: (chunk: Buffer) => void;
  toString: () => string;
  isTruncated: () => boolean;
}

const TRUNCATION_NOTICE = '\n[output truncated at 64 KB]\n';

function createBoundedBuffer(maxBytes: number): BoundedOutputBuffer {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let truncated = false;

  return {
    append(chunk: Buffer) {
      if (truncated) {
        return;
      }
      const remaining = maxBytes - totalBytes;
      if (chunk.length <= remaining) {
        chunks.push(chunk);
        totalBytes += chunk.length;
        return;
      }
      if (remaining > 0) {
        chunks.push(chunk.subarray(0, remaining));
        totalBytes += remaining;
      }
      truncated = true;
    },
    toString() {
      const text = Buffer.concat(chunks, totalBytes).toString('utf8');
      return truncated ? `${text}${TRUNCATION_NOTICE}` : text;
    },
    isTruncated() {
      return truncated;
    },
  };
}

function clampTimeout(timeoutMs: number | undefined): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
    return SANDBOX_LIMITS.maxTimeoutMs;
  }
  return Math.min(
    SANDBOX_LIMITS.maxTimeoutMs,
    Math.max(SANDBOX_LIMITS.minTimeoutMs, Math.floor(timeoutMs))
  );
}

function sanitizeContainerSuffix(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return cleaned || randomUUID().replace(/-/g, '').slice(0, 12);
}

export function buildDockerArgs(options: {
  containerName: string;
  hostDir: string;
  language: SupportedLanguage;
  execMarker?: string;
}): string[] {
  const config = getLanguageConfig(options.language);
  const envArgs: string[] = [];
  for (const [key, value] of Object.entries(config.env)) {
    envArgs.push('-e', `${key}=${value}`);
  }
  const command = config.buildCommand(options.execMarker);

  return [
    'run',
    '--rm',
    '--pull=never',
    '--name',
    options.containerName,
    '--network',
    'none',
    '--memory',
    SANDBOX_LIMITS.memory,
    '--memory-swap',
    SANDBOX_LIMITS.memorySwap,
    '--cpus',
    SANDBOX_LIMITS.cpus,
    '--pids-limit',
    SANDBOX_LIMITS.pidsLimit,
    '--read-only',
    '--tmpfs',
    config.tmpfsMount,
    '--user',
    SANDBOX_LIMITS.user,
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--ipc',
    'none',
    '--ulimit',
    `nofile=${SANDBOX_LIMITS.nofile}`,
    '--ulimit',
    `fsize=${SANDBOX_LIMITS.fsizeBytes}`,
    '--workdir',
    '/sandbox',
    '-v',
    `${options.hostDir}:/sandbox:ro`,
    ...envArgs,
    config.image,
    ...command,
  ];
}

function runDockerControl(args: string[]): Promise<void> {
  return new Promise((resolve) => {
    const proc = spawn('docker', args, {
      stdio: 'ignore',
      shell: false,
    });
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve();
    }, 3_000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve();
    });
    proc.on('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function forceStopContainer(containerName: string): Promise<void> {
  await runDockerControl(['kill', containerName]);
  await runDockerControl(['rm', '-f', containerName]);
}

export async function runInSandbox(
  request: SandboxExecutionRequest
): Promise<SandboxExecutionResult> {
  const config = getLanguageConfig(request.language);
  const timeoutMs = clampTimeout(request.timeoutMs);

  const codeByteLength = Buffer.byteLength(request.code, 'utf8');
  if (codeByteLength === 0) {
    return {
      status: 'error',
      stdout: '',
      stderr: 'error: source file is empty. Write some code before running.',
      exitCode: 1,
      executionTimeMs: 0,
      timedOut: false,
      truncated: false,
      language: config.id,
    };
  }
  if (codeByteLength > SANDBOX_LIMITS.maxCodeBytes) {
    return {
      status: 'error',
      stdout: '',
      stderr: `error: source file exceeds maximum allowed size (${SANDBOX_LIMITS.maxCodeBytes} bytes).`,
      exitCode: 1,
      executionTimeMs: 0,
      timedOut: false,
      truncated: false,
      language: config.id,
    };
  }

  const suffix = sanitizeContainerSuffix(request.jobId ?? randomUUID());
  const containerName = `collab-run-${suffix}-${randomUUID().slice(0, 8)}`;
  const hostTempDir = await mkdtemp(join(tmpdir(), 'collab-ide-run-'));
  const hostSourcePath = join(hostTempDir, config.sourceFileName);

  try {
    await writeFile(hostSourcePath, request.code, { encoding: 'utf8', mode: 0o644 });
    // Ensure non-root container UID 10001 can traverse and read the bind mount regardless of host umask.
    await chmod(hostTempDir, 0o755);
    await chmod(hostSourcePath, 0o644);

    const execMarker = config.compileTimeoutMs
      ? `__COLLAB_EXEC_${randomUUID().replace(/-/g, '')}__`
      : undefined;

    const dockerArgs = buildDockerArgs({
      containerName,
      hostDir: hostTempDir,
      language: config.id,
      execMarker,
    });

    const stdoutBuffer = createBoundedBuffer(SANDBOX_LIMITS.maxOutputBytes);
    const stderrBuffer = createBoundedBuffer(SANDBOX_LIMITS.maxOutputBytes);
    const startTime = performance.now();

    return await new Promise<SandboxExecutionResult>((resolve) => {
      let settled = false;
      let timedOut = false;
      let timedOutPhase: 'compile' | 'execution' = execMarker
        ? 'compile'
        : 'execution';
      let execStarted = !execMarker;
      let pendingMarkerCarry = '';
      let activeTimer: NodeJS.Timeout | undefined;
      let killEscalationTimer: NodeJS.Timeout | undefined;

      const markerToken = execMarker ? `${execMarker}\n` : '';

      const child = spawn('docker', dockerArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });

      const triggerTimeout = (phase: 'compile' | 'execution') => {
        if (settled || timedOut) {
          return;
        }
        timedOut = true;
        timedOutPhase = phase;
        void forceStopContainer(containerName);
        killEscalationTimer = setTimeout(() => {
          child.kill('SIGKILL');
        }, SANDBOX_LIMITS.killGraceMs);
      };

      const startTimer = (phase: 'compile' | 'execution', durationMs: number) => {
        if (activeTimer) {
          clearTimeout(activeTimer);
        }
        activeTimer = setTimeout(() => triggerTimeout(phase), durationMs);
      };

      if (execMarker && config.compileTimeoutMs) {
        startTimer('compile', config.compileTimeoutMs);
      } else {
        startTimer('execution', timeoutMs);
      }

      const finish = (
        status: SandboxStatus,
        exitCode: number,
        extraStderr?: string
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        if (activeTimer) {
          clearTimeout(activeTimer);
        }
        if (killEscalationTimer) {
          clearTimeout(killEscalationTimer);
        }
        if (pendingMarkerCarry.length > 0) {
          stderrBuffer.append(Buffer.from(pendingMarkerCarry, 'utf8'));
          pendingMarkerCarry = '';
        }

        const executionTimeMs = Math.max(
          0,
          Math.round(performance.now() - startTime)
        );
        const rawStderr = stderrBuffer.toString();
        const combinedStderr = extraStderr
          ? rawStderr
            ? `${rawStderr.trimEnd()}\n${extraStderr}`
            : extraStderr
          : rawStderr;

        resolve({
          status,
          stdout: stdoutBuffer.toString(),
          stderr: combinedStderr,
          exitCode,
          executionTimeMs,
          timedOut,
          truncated: stdoutBuffer.isTruncated() || stderrBuffer.isTruncated(),
          language: config.id,
        });
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuffer.append(chunk);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        if (execStarted || !markerToken) {
          stderrBuffer.append(chunk);
          return;
        }

        const combined = pendingMarkerCarry + chunk.toString('utf8');
        const markerIndex = combined.indexOf(markerToken);
        if (markerIndex !== -1) {
          const before = combined.slice(0, markerIndex);
          const after = combined.slice(markerIndex + markerToken.length);
          pendingMarkerCarry = '';
          execStarted = true;
          startTimer('execution', timeoutMs);
          if (before.length > 0) {
            stderrBuffer.append(Buffer.from(before, 'utf8'));
          }
          if (after.length > 0) {
            stderrBuffer.append(Buffer.from(after, 'utf8'));
          }
          return;
        }

        // Keep enough trailing characters to match the marker across chunk boundaries.
        const keepLength = Math.max(0, markerToken.length - 1);
        const flushLength = combined.length - keepLength;
        if (flushLength > 0) {
          stderrBuffer.append(Buffer.from(combined.slice(0, flushLength), 'utf8'));
          pendingMarkerCarry = combined.slice(flushLength);
        } else {
          pendingMarkerCarry = combined;
        }
      });

      child.on('error', (error: NodeJS.ErrnoException) => {
        const message =
          error.code === 'ENOENT'
            ? 'error: Docker CLI ("docker") was not found on PATH. Install Docker Engine to run sandboxed code.'
            : `error: failed to launch sandbox container: ${error.message}`;
        finish('error', -1, message);
      });

      child.on('close', (code) => {
        if (timedOut) {
          const message =
            timedOutPhase === 'compile'
              ? `Compilation timed out after ${config.compileTimeoutMs ?? 15_000} ms and the sandbox container was killed.`
              : `Execution timed out after ${timeoutMs} ms and the sandbox container was killed.`;
          finish('timeout', 124, message);
          return;
        }

        const exitCode = code ?? -1;
        if (exitCode === 0) {
          finish('completed', 0);
          return;
        }

        const oomHint =
          exitCode === 137
            ? `Process terminated with exit code 137 (likely exceeded the ${SANDBOX_LIMITS.memory} memory limit or was killed).`
            : undefined;
        finish('error', exitCode, oomHint);
      });
    });
  } finally {
    await rm(hostTempDir, { recursive: true, force: true });
  }
}
