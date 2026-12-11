import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { InstallCandidate } from './candidates.js';
import { directoryExists, steamRoots } from './candidates.js';
import { asNode, asString, parseVdf, readVdfFile, steamAppsDir } from './vdf.js';

interface SteamLibraryFolder {
  path?: string;
}

/** Read `libraryfolders.vdf` and return every existing library root. */
export async function readSteamLibraries(steamRoot: string): Promise<string[]> {
  const libraries = new Set<string>();
  if (await directoryExists(steamRoot)) libraries.add(steamRoot);

  const file = path.join(steamAppsDir(steamRoot), 'libraryfolders.vdf');
  try {
    const doc = await readVdfFile(file);
    const folderNode = asNode(doc.libraryfolders);
    if (folderNode) {
      for (const [key, value] of Object.entries(folderNode)) {
        if (!/^\d+$/.test(key)) continue;
        const entry = asNode(value);
        const libraryPath = entry ? asString(entry.path) : null;
        if (libraryPath) libraries.add(libraryPath);
      }
    }
  } catch {
    // Older clients store the content inline; a missing file is not an error.
  }

  const existing: string[] = [];
  for (const library of libraries) {
    if (await directoryExists(path.join(steamAppsDir(library)))) existing.push(library);
  }
  return existing;
}

interface AppManifestState {
  appid?: string;
  name?: string;
  installdir?: string;
}

export async function parseAppManifest(file: string): Promise<{
  appId: string;
  name: string;
  installDirName: string;
} | null> {
  try {
    const doc = await readVdfFile(file);
    const state = asNode(doc.AppState);
    if (!state) return null;
    const typed = state as unknown as AppManifestState;
    const appId = typeof typed.appid === 'string' ? typed.appid : null;
    const name = typeof typed.name === 'string' ? typed.name : null;
    const installDirName = typeof typed.installdir === 'string' ? typed.installdir : null;
    if (!appId || !name || !installDirName) return null;
    return { appId, name, installDirName };
  } catch {
    return null;
  }
}

/** Discover Steam-installed games from app manifests. */
export async function discoverSteamGames(
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstallCandidate[]> {
  const candidates: InstallCandidate[] = [];
  const seen = new Set<string>();

  for (const root of steamRoots(env)) {
    const libraries = await readSteamLibraries(root);
    for (const library of libraries) {
      const appsDir = steamAppsDir(library);
      let entries: string[] = [];
      try {
        entries = await fs.readdir(appsDir);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!/^appmanifest_\d+\.acf$/i.test(entry)) continue;
        const manifest = await parseAppManifest(path.join(appsDir, entry));
        if (!manifest) continue;
        const installDir = path.join(appsDir, 'common', manifest.installDirName);
        if (!(await directoryExists(installDir))) continue;
        const key = installDir.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({
          name: manifest.name,
          installDir,
          source: 'steam',
          appId: manifest.appId,
          evidence: [`Steam 清单 ${entry}（AppID ${manifest.appId}）`],
        });
      }
    }
  }

  return candidates;
}


