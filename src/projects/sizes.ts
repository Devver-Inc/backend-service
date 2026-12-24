import { Size } from './project.types';

export interface Usage {
  memoryMi: number;
  cpuMillis: number;
  diskGi: number;
}

/** Limits of a project's namespace: memory limits, CPU requests and volumes, summed. */
export const PROJECT_QUOTAS: Record<Size, Usage> = {
  s: { memoryMi: 4096, cpuMillis: 1000, diskGi: 20 },
  m: { memoryMi: 8192, cpuMillis: 2000, diskGi: 40 },
  l: { memoryMi: 16384, cpuMillis: 4000, diskGi: 100 },
};

/** The deploy agent counts in the quota: it runs in the project's namespace. */
export const AGENT_USAGE: Usage = {
  memoryMi: 2048,
  cpuMillis: 500,
  diskGi: 10,
};

export const SERVICE_SIZES: Record<
  Size,
  { memoryMi: number; cpuMillis: number }
> = {
  s: { memoryMi: 512, cpuMillis: 125 },
  m: { memoryMi: 1024, cpuMillis: 250 },
  l: { memoryMi: 2048, cpuMillis: 500 },
};

// A pod may burst to four times the CPU it reserves.
export const CPU_BURST = 4;

export const parseGi = (size: string): number => Number.parseInt(size, 10);

export const projectUsage = (
  services: { size: Size; volume?: { size: string } | null }[],
): Usage =>
  services.reduce(
    (total, { size, volume }) => ({
      memoryMi: total.memoryMi + SERVICE_SIZES[size].memoryMi,
      cpuMillis: total.cpuMillis + SERVICE_SIZES[size].cpuMillis,
      diskGi: total.diskGi + (volume ? parseGi(volume.size) : 0),
    }),
    AGENT_USAGE,
  );

export const fitsQuota = (usage: Usage, quota: Usage): boolean =>
  usage.memoryMi <= quota.memoryMi &&
  usage.cpuMillis <= quota.cpuMillis &&
  usage.diskGi <= quota.diskGi;
