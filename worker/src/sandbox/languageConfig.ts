export type SupportedLanguage = 'cpp' | 'python';

export interface LanguageConfig {
  id: SupportedLanguage;
  image: string;
  sourceFileName: string;
  tmpfsMount: string;
  env: Record<string, string>;
  compileTimeoutMs?: number;
  buildCommand: (execMarker?: string) => string[];
  command: string[];
}

const CPP_COMPILE_FLAGS = '-std=c++23 -O1 -Wall -Wextra';

function buildCppCommand(execMarker?: string): string[] {
  const compileAndRun = execMarker
    ? `g++ ${CPP_COMPILE_FLAGS} /sandbox/main.cpp -o /tmp/main || exit $?; printf '%s\\n' "$1" >&2; exec /tmp/main`
    : `g++ ${CPP_COMPILE_FLAGS} /sandbox/main.cpp -o /tmp/main && exec /tmp/main`;
  return execMarker
    ? ['sh', '-c', compileAndRun, '_', execMarker]
    : ['sh', '-c', compileAndRun];
}

export const LANGUAGE_CONFIGS: Readonly<Record<SupportedLanguage, LanguageConfig>> = {
  cpp: {
    id: 'cpp',
    image: process.env.CPP_SANDBOX_IMAGE ?? 'collab-ide-sandbox-cpp:latest',
    sourceFileName: 'main.cpp',
    // C++ compiles /sandbox/main.cpp into /tmp/main, so /tmp requires exec while /sandbox remains :ro.
    tmpfsMount: '/tmp:rw,exec,nosuid,nodev,size=32m,mode=1777',
    env: {
      HOME: '/tmp',
      TMPDIR: '/tmp',
    },
    // Allow compilation under --cpus 0.5 without eating into the strict 5s execution budget.
    compileTimeoutMs: 15_000,
    buildCommand: buildCppCommand,
    command: buildCppCommand(),
  },
  python: {
    id: 'python',
    image: process.env.PYTHON_SANDBOX_IMAGE ?? 'collab-ide-sandbox-python:latest',
    sourceFileName: 'main.py',
    // Python runs interpreted code directly from /sandbox:ro; /tmp stays non-executable.
    tmpfsMount: '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777',
    env: {
      HOME: '/tmp',
      TMPDIR: '/tmp',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUNBUFFERED: '1',
    },
    buildCommand: () => ['python3', '-I', '/sandbox/main.py'],
    command: ['python3', '-I', '/sandbox/main.py'],
  },
};

export function getLanguageConfig(language: string): LanguageConfig {
  if (!Object.prototype.hasOwnProperty.call(LANGUAGE_CONFIGS, language)) {
    throw new Error(`Unsupported language: "${language}". Allowed: cpp, python.`);
  }
  return LANGUAGE_CONFIGS[language as SupportedLanguage];
}
