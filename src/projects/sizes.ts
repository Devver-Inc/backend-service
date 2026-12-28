import { Size } from './project.types';

export interface Usage {
  memoryMi: number;
  cpuMillis: number;
  diskGi: number;
}

/** What a project's services may take: the memory and CPU of their sizes and their volumes, summed. */
export const PROJECT_QUOTAS: Record<Size, Usage> = {
  s: { memoryMi: 4096, cpuMillis: 1000, diskGi: 20 },
  m: { memoryMi: 8192, cpuMillis: 2000, diskGi: 40 },
  l: { memoryMi: 16384, cpuMillis: 4000, diskGi: 100 },
};

// The git pod and the agent inside each code pod are ours, not the project's:
// added to the namespace's quota, never to the usage.
export const GIT_USAGE: Usage = {
  memoryMi: 512,
  cpuMillis: 125,
  diskGi: 5,
};
/** Measured at 50 to 65 Mi, on top of the memory of the service's size. */
export const AGENT_MEMORY_MI = 128;

export const SERVICE_SIZES: Record<
  Size,
  { memoryMi: number; cpuMillis: number }
> = {
  s: { memoryMi: 512, cpuMillis: 125 },
  m: { memoryMi: 1024, cpuMillis: 250 },
  l: { memoryMi: 2048, cpuMillis: 500 },
};

// A pod may burst to four times the CPU of its size.
export const CPU_BURST = 4;

interface Requests {
  memoryMi: number;
  cpuMillis: number;
}

/** What Kubernetes sets aside for a pod: less than its size, so that a node holds more of them. */
export const GIT_REQUESTS: Requests = { memoryMi: 128, cpuMillis: 50 };
/** The agent included. */
export const CODE_REQUESTS: Record<Size, Requests> = {
  s: { memoryMi: 256, cpuMillis: 100 },
  m: { memoryMi: 384, cpuMillis: 150 },
  l: { memoryMi: 768, cpuMillis: 300 },
};
export const IMAGE_REQUESTS: Record<Size, Requests> = {
  s: { memoryMi: 256, cpuMillis: 100 },
  m: { memoryMi: 512, cpuMillis: 200 },
  l: { memoryMi: 1024, cpuMillis: 400 },
};

/** `workspace.sizeLimit` of helm-chart-service-template: past it, Kubernetes evicts the code pod. */
export const WORKSPACE_GI = 10;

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
    { memoryMi: 0, cpuMillis: 0, diskGi: 0 },
  );

export const fitsQuota = (usage: Usage, quota: Usage): boolean =>
  usage.memoryMi <= quota.memoryMi &&
  usage.cpuMillis <= quota.cpuMillis &&
  usage.diskGi <= quota.diskGi;
