import { branchHost } from './branch-host.function';

interface Candidate {
  projectId: string;
  serviceName: string;
  branch: string | null;
  deployedAt: Date;
  createdAt: Date;
}

// Records from before `deployedAt` existed fall back to their creation.
export const deployedAt = (
  d: Pick<Candidate, 'deployedAt' | 'createdAt'>,
): number => new Date(d.deployedAt ?? d.createdAt).getTime();

/** The latest of each branch and service: the one the branch URL serves. */
export const currentDeployments = <T extends Candidate>(ready: T[]): T[] => {
  const latest = new Map<string, T>();
  for (const d of ready) {
    if (!d.branch) continue;
    // By host: two branch names may give one URL.
    const host = branchHost(d.branch, d.serviceName, d.projectId, '');
    const current = latest.get(host);
    if (!current || deployedAt(d) >= deployedAt(current)) latest.set(host, d);
  }
  return [...latest.values()];
};
