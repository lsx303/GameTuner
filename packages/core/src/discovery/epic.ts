import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { InstallCandidate } from './candidates.js';
import { directoryExists } from './candidates.js';

interface EpicInstallation {
  InstallLocation?: string;
  AppName?: string;
  AppDisplayName?: string;
}

interface EpicManifest {
  DisplayName?: string;
  InstallLocation?: string;
  AppName?: string;
}

/**
 * Discover Epic Games Store installations.
 *
 * Two evidence sources are used: the legacy `LauncherInstalled.dat` index and
 * the per-game `.item` manifests. Both are read-only; a missing or unreadable
 * file only removes that source.
 */
export async function discoverEpicGames(
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstallCandidate[]> {
  const byDir = new Map<string, InstallCandidate>();
  const programData = env.ProgramData ?? 'C:\\ProgramData';
  const isGuid = (value: string): boolean => /^[0-9a-f]{32}$/i.test(value.trim());

  const add = async (
    name: string,
    installDir: string | undefined,
    appId: string | null,
    evidence: string,
  ): Promise<void> => {
    if (!installDir) return;
    if (!(await directoryExists(installDir))) return;
    const key = installDir.toLowerCase();
    const existing = byDir.get(key);
    if (existing) {
      // The legacy index frequently stores a GUID instead of a display name;
      // a later manifest with a readable name upgrades it.
      if (isGuid(existing.name) && !isGuid(name)) existing.name = name;
      return;
    }
    byDir.set(key, { name, installDir, source: 'epic', appId, evidence: [evidence] });
  };

  const launcherFile = path.join(
    programData,
    'Epic',
    'UnrealEngineLauncher',
    'LauncherInstalled.dat',
  );

  try {
    const text = await fs.readFile(launcherFile, 'utf8');
    const parsed = JSON.parse(text) as { InstallationList?: EpicInstallation[] };
    for (const installation of parsed.InstallationList ?? []) {
      await add(
        installation.AppDisplayName ?? installation.AppName ?? 'Unreal Engine 游戏',
        installation.InstallLocation,
        installation.AppName ?? null,
        `Epic LauncherInstalled.dat（${installation.AppName ?? '未知 AppName'}）`,
      );
    }
  } catch {
    // Not installed, or the file is unreadable.
  }

  const manifestsDir = path.join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  try {
    const entries = await fs.readdir(manifestsDir);
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.item')) continue;
      try {
        const text = await fs.readFile(path.join(manifestsDir, entry), 'utf8');
        const manifest = JSON.parse(text) as EpicManifest;
        await add(
          manifest.DisplayName ?? manifest.AppName ?? 'Unreal Engine 游戏',
          manifest.InstallLocation,
          manifest.AppName ?? null,
          `Epic 清单 ${entry}`,
        );
      } catch {
        // A single corrupt manifest must not abort the scan.
      }
    }
  } catch {
    // No manifest directory.
  }

  return [...byDir.values()];
}
