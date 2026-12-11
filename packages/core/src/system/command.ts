import { execFile } from 'node:child_process';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  timeoutMs?: number;
  cwd?: string;
}

/** Injectable process boundary so tests never spawn real system commands. */
export interface CommandRunner {
  run(file: string, args: string[], options?: CommandOptions): Promise<CommandResult>;
}

export const defaultCommandRunner: CommandRunner = {
  run(file, args, options = {}) {
    return new Promise((resolve) => {
      execFile(
        file,
        args,
        {
          timeout: options.timeoutMs ?? 20_000,
          cwd: options.cwd,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          const code =
            error && typeof (error as { code?: unknown }).code === 'number'
              ? ((error as { code: number }).code)
              : error
                ? 1
                : 0;
          resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' });
        },
      );
    });
  },
};

export function powershellPath(): string {
  return 'powershell.exe';
}

/** Run a PowerShell script and return its stdout, throwing on failure. */
export async function runPowerShell(
  runner: CommandRunner,
  script: string,
  timeoutMs = 20_000,
): Promise<string> {
  const result = await runner.run(
    powershellPath(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeoutMs },
  );
  if (result.code !== 0) {
    throw new Error(`PowerShell 执行失败 (${result.code}): ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout;
}
