import path from 'node:path';
import type { GameInstallation, RunningGame } from '../types.js';
import { runPowerShell, type CommandRunner } from '../system/command.js';

const PROCESS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
$items = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object {
  [ordered]@{ pid = $_.ProcessId; name = $_.Name; executablePath = $_.ExecutablePath }
})
ConvertTo-Json -InputObject $items -Depth 4 -Compress
`;

interface RawProcess {
  pid?: number;
  name?: string;
  executablePath?: string;
}

/** Read the process list through CIM and normalise the JSON shape. */
export async function listRunningProcesses(runner: CommandRunner): Promise<RawProcess[]> {
  const stdout = await runPowerShell(runner, PROCESS_SCRIPT, 15_000);
  const trimmed = stdout.trim();
  if (trimmed === '') return [];
  try {
    const parsed = JSON.parse(trimmed) as RawProcess | RawProcess[];
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter((entry) => typeof entry.pid === 'number');
  } catch {
    return [];
  }
}

function isInside(child: string, parent: string): boolean {
  const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
  const childKey = normalize(child);
  const parentKey = normalize(parent);
  return childKey === parentKey || childKey.startsWith(`${parentKey}${path.sep}`);
}

/**
 * Map running processes to known installations.
 *
 * A process counts as "the game running" only when its executable lives inside
 * the install directory, or its file name matches the identified executable.
 * A name match alone is recorded but not treated as proof.
 */
export function matchRunningProcesses(
  processes: RawProcess[],
  installations: GameInstallation[],
): RunningGame[] {
  const games: RunningGame[] = [];
  for (const process of processes) {
    const pid = process.pid;
    if (typeof pid !== 'number') continue;
    const executablePath = process.executablePath ?? null;
    const name = process.name ?? (executablePath ? path.basename(executablePath) : 'unknown');

    let gameId: string | null = null;
    if (executablePath) {
      const match = installations.find((installation) => isInside(executablePath, installation.installDir));
      if (match) gameId = match.id;
      if (!gameId) {
        const base = path.basename(executablePath).toLowerCase();
        const named = installations.find(
          (installation) =>
            installation.executable !== null &&
            path.basename(installation.executable).toLowerCase() === base,
        );
        if (named) gameId = named.id;
      }
    }

    games.push({ pid, name, executablePath, gameId });
  }
  return games;
}

/** Games among the running processes, limited to identified installations. */
export function runningGamesOnly(running: RunningGame[]): RunningGame[] {
  return running.filter((entry) => entry.gameId !== null);
}
