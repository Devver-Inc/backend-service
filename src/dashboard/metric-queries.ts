import {
  agentName,
  projectNamespace,
} from 'src/_utils/functions/project-keys.function';

export interface ServiceRef {
  projectId: string;
  name: string;
  /** null: a code service. */
  image: string | null;
}

export const podOf = ({
  name,
  image,
}: Omit<ServiceRef, 'projectId'>): string => (image ? name : agentName(name));

/** Every project's namespace, or only these. */
export const namespaces = (projectIds?: string[]): string =>
  projectIds ? `p-(${projectIds.join('|')})` : 'p-[0-9a-f]{24}';

const BY_POD = 'sum by (namespace, pod)';

/** PromQL per pod; `over` wraps a gauge, `rate` a counter. */
export const podQueries = (
  ns: string,
  over: (selector: string) => string,
  rate: (selector: string) => string,
) => {
  const container = `namespace=~"${ns}", container!="", image!=""`;
  const pod = `namespace=~"${ns}"`;
  return {
    memory: `${BY_POD} (${over(`container_memory_working_set_bytes{${container}}`)})`,
    agentMemory: `${BY_POD} (${over(`devver_agent_memory_bytes{${pod}}`)})`,
    cpu: `${BY_POD} (${rate(`container_cpu_usage_seconds_total{${container}}`)})`,
    agentCpu: `${BY_POD} (${rate(`devver_agent_cpu_seconds_total{${pod}}`)})`,
    received: `${BY_POD} (${rate(`container_network_receive_bytes_total{${pod}, interface!="lo"}`)})`,
    sent: `${BY_POD} (${rate(`container_network_transmit_bytes_total{${pod}, interface!="lo"}`)})`,
  };
};

/** Traefik names a service `<namespace>-<our name>-…@<provider>`, whatever made its route. */
export const trafficQueries = (
  ns: string,
  rate: (selector: string) => string,
) => {
  const all = `traefik_service_requests_total{service=~"${ns}-.*"}`;
  const errors = `traefik_service_requests_total{service=~"${ns}-.*", code=~"5.."}`;
  return {
    requests: `sum by (service) (${rate(all)})`,
    errors: `sum by (service) (${rate(errors)})`,
  };
};

export const serviceKey = (projectId: string, name: string): string =>
  `${projectId}/${name}`;

/** Finds which service a sample is about, by its pod or its Traefik service. */
export class ServiceIndex {
  private readonly byPod = new Map<string, string>();
  private readonly prefixes: { prefix: string; key: string }[];

  constructor(services: ServiceRef[]) {
    this.prefixes = services
      .map((service) => {
        const key = serviceKey(service.projectId, service.name);
        const namespace = projectNamespace(service.projectId);
        this.byPod.set(`${namespace}/${podOf(service)}-0`, key);
        return { prefix: `${namespace}-${podOf(service)}-`, key };
      })
      // `api-v2` before `api`.
      .sort((a, b) => b.prefix.length - a.prefix.length);
  }

  find = (labels: Record<string, string>): string | undefined =>
    labels.service
      ? this.prefixes.find(({ prefix }) => labels.service.startsWith(prefix))
          ?.key
      : this.byPod.get(`${labels.namespace}/${labels.pod}`);
}
