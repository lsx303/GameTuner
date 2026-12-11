import type { CommandRunner } from '../system/command.js';
import { runPowerShell } from '../system/command.js';

/**
 * Read the ProductVersion of a Windows executable.
 *
 * PowerShell returns the string `null` when the binary carries no version
 * resource, and the whole probe is best-effort: identification must still work
 * (read-only) when it fails.
 */
export async function readExecutableProductVersion(
  runner: CommandRunner,
  executablePath: string,
): Promise<string | null> {
  const escaped = executablePath.replace(/'/g, "''");
  const script = [
    'try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}',
    `$item = Get-Item -LiteralPath '${escaped}' -ErrorAction Stop`,
    'if ($item.VersionInfo) { $item.VersionInfo.ProductVersion } else { "" }',
  ].join('\n');

  try {
    const out = await runPowerShell(runner, script, 8_000);
    const value = out.trim();
    return value === '' ? null : value;
  } catch {
    return null;
  }
}
