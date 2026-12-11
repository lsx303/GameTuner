import type {
  CpuInfo,
  GpuInfo,
  HardwareProfile,
  MemoryInfo,
  OsInfo,
} from '../types.js';
import { runPowerShell, type CommandRunner } from '../system/command.js';

const HARDWARE_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$cs = Get-CimInstance Win32_ComputerSystem
$os = Get-CimInstance Win32_OperatingSystem

$vramMap = @{}
$classKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
Get-ChildItem $classKey | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.DriverDesc) {
    $size = $p.'HardwareInformation.qwMemorySize'
    if ($null -ne $size) { $vramMap[$p.DriverDesc] = [int64]$size }
  }
}

$gpus = @()
Get-CimInstance Win32_VideoController | ForEach-Object {
  $vram = $null
  if ($vramMap.ContainsKey($_.Name)) { $vram = $vramMap[$_.Name] }
  elseif ($_.AdapterRAM -and $_.AdapterRAM -gt 0) { $vram = [int64]$_.AdapterRAM }
  $gpus += [ordered]@{
    name = $_.Name
    vendor = $_.AdapterCompatibility
    driverVersion = $_.DriverVersion
    vramBytes = $vram
    pnpId = $_.PNPDeviceID
    status = $_.Status
  }
}

[ordered]@{
  cpu = if ($cpu) { [ordered]@{
    name = $cpu.Name
    cores = $cpu.NumberOfCores
    logicalProcessors = $cpu.NumberOfLogicalProcessors
    maxClockMhz = $cpu.MaxClockSpeed
  } } else { $null }
  memory = if ($cs) { [ordered]@{
    totalBytes = [int64]$cs.TotalPhysicalMemory
    availableBytes = if ($os) { [int64]$os.FreePhysicalMemory * 1024 } else { $null }
  } } else { $null }
  os = if ($os) { [ordered]@{
    caption = $os.Caption
    version = $os.Version
    build = $os.BuildNumber
    architecture = $os.OSArchitecture
  } } else { $null }
  gpus = $gpus
} | ConvertTo-Json -Depth 6 -Compress
`;

interface RawHardware {
  cpu?: {
    name?: string | null;
    cores?: number | string | null;
    logicalProcessors?: number | string | null;
    maxClockMhz?: number | string | null;
  } | null;
  memory?: { totalBytes?: number | string | null; availableBytes?: number | string | null } | null;
  os?: {
    caption?: string | null;
    version?: string | null;
    build?: string | string[] | null;
    architecture?: string | null;
  } | null;
  gpus?: Array<{
    name?: string | null;
    vendor?: string | null;
    driverVersion?: string | null;
    vramBytes?: number | string | null;
    pnpId?: string | null;
    status?: string | null;
  }> | null;
}

function toInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return null;
}

function gpuIsSoftwareOnly(gpu: { name?: string | null; vendor?: string | null }): boolean {
  const name = (gpu.name ?? '').toLowerCase();
  const vendor = (gpu.vendor ?? '').toLowerCase();
  const softwareHints = ['microsoft basic render', 'microsoft basic display', 'remote display', 'virtual display'];
  if (softwareHints.some((hint) => name.includes(hint))) return true;
  if (vendor.includes('microsoft')) return true;
  return false;
}

/** Turn the JSON emitted by the PowerShell probe into a normalised profile. */
export function parseHardwareJson(raw: string, capturedAt = new Date().toISOString()): HardwareProfile {
  const warnings: string[] = [];
  let parsed: RawHardware;
  try {
    parsed = JSON.parse(raw) as RawHardware;
  } catch {
    return {
      capturedAt,
      source: 'unknown',
      cpu: null,
      gpus: [],
      memory: null,
      os: null,
      warnings: ['硬件信息不是合法 JSON，无法解析。'],
    };
  }

  let cpu: CpuInfo | null = null;
  if (parsed.cpu && parsed.cpu.name) {
    cpu = {
      name: parsed.cpu.name.trim(),
      cores: toInt(parsed.cpu.cores) ?? 0,
      logicalProcessors: toInt(parsed.cpu.logicalProcessors) ?? 0,
      maxClockMhz: toInt(parsed.cpu.maxClockMhz),
    };
    if (cpu.cores === 0) warnings.push('未能读取 CPU 物理核心数。');
  } else {
    warnings.push('未能读取 CPU 信息。');
  }

  const gpus: GpuInfo[] = [];
  for (const rawGpu of parsed.gpus ?? []) {
    if (!rawGpu.name) continue;
    if (gpuIsSoftwareOnly(rawGpu)) {
      warnings.push(`已忽略软件/虚拟显示适配器：${rawGpu.name}`);
      continue;
    }
    const vramBytes = toInt(rawGpu.vramBytes);
    if (vramBytes === null || vramBytes <= 0) {
      warnings.push(`显卡 ${rawGpu.name} 未报告可用显存大小。`);
    }
    gpus.push({
      name: rawGpu.name.trim(),
      vendor: (rawGpu.vendor ?? '').trim(),
      vramBytes: vramBytes && vramBytes > 0 ? vramBytes : null,
      driverVersion: rawGpu.driverVersion?.trim() || null,
    });
  }
  if (gpus.length === 0) warnings.push('未发现可用的独立显卡。');

  let memory: MemoryInfo | null = null;
  if (parsed.memory && toInt(parsed.memory.totalBytes)) {
    memory = {
      totalBytes: toInt(parsed.memory.totalBytes) as number,
      availableBytes: toInt(parsed.memory.availableBytes),
    };
  } else {
    warnings.push('未能读取系统内存总量。');
  }

  let os: OsInfo | null = null;
  if (parsed.os && parsed.os.caption) {
    const build = Array.isArray(parsed.os.build) ? parsed.os.build[0] : parsed.os.build;
    os = {
      caption: parsed.os.caption.trim(),
      version: (parsed.os.version ?? '').trim(),
      build: (build ?? '').trim(),
      architecture: (parsed.os.architecture ?? '').trim(),
    };
  }

  return {
    capturedAt,
    source: 'cim',
    cpu,
    gpus,
    memory,
    os,
    warnings,
  };
}

export interface HardwareProbeOptions {
  runner?: CommandRunner;
  now?: () => Date;
}

/** Read hardware through CIM. Never throws: partial data is returned with warnings. */
export async function probeHardware(options: HardwareProbeOptions = {}): Promise<HardwareProfile> {
  const runner = options.runner;
  const now = options.now ?? (() => new Date());
  const capturedAt = now().toISOString();

  if (!runner) {
    return {
      capturedAt,
      source: 'unknown',
      cpu: null,
      gpus: [],
      memory: null,
      os: null,
      warnings: ['未配置命令执行器，无法读取硬件信息。'],
    };
  }

  try {
    const raw = await runPowerShell(runner, HARDWARE_SCRIPT, 30_000);
    const profile = parseHardwareJson(raw, capturedAt);
    return profile;
  } catch (error) {
    return {
      capturedAt,
      source: 'unknown',
      cpu: null,
      gpus: [],
      memory: null,
      os: null,
      warnings: [`硬件探测失败：${(error as Error).message}`],
    };
  }
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '未知';
  const gib = bytes / 1024 ** 3;
  if (gib >= 1) return `${gib.toFixed(1)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}
