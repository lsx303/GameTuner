import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface InstallCandidate {
  name: string;
  installDir: string;
  source: 'steam' | 'epic' | 'manual' | 'process' | 'known-db';
  appId: string | null;
  evidence: string[];
}

export async function directoryExists(dir: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dir);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function fileExists(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    return stat.isFile();
  } catch {
    return false;
  }
}

export function defaultScanRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = new Set<string>();
  const programFiles = env.ProgramFiles;
  const programFilesX86 = env['ProgramFiles(x86)'];
  const programData = env.ProgramData ?? 'C:\\ProgramData';
  const localAppData = env.LOCALAPPDATA;

  if (programFilesX86) {
    roots.add(path.join(programFilesX86, 'Steam'));
    roots.add(path.join(programFilesX86, 'Epic Games'));
  }
  if (programFiles) {
    roots.add(path.join(programFiles, 'Steam'));
    roots.add(path.join(programFiles, 'Epic Games'));
  }
  roots.add(programData);
  if (localAppData) {
    roots.add(path.join(localAppData, 'Programs'));
  }

  return [...roots];
}

export function steamRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = new Set<string>();
  if (env.STEAM_PATH) roots.add(env.STEAM_PATH);
  const programFilesX86 = env['ProgramFiles(x86)'];
  const programFiles = env.ProgramFiles;
  if (programFilesX86) roots.add(path.join(programFilesX86, 'Steam'));
  if (programFiles) roots.add(path.join(programFiles, 'Steam'));
  return [...roots];
}

export function epicManifestDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const programData = env.ProgramData ?? 'C:\\ProgramData';
  return [
    path.join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests'),
    path.join(programData, 'Epic', 'UnrealEngineLauncher'),
  ];
}
