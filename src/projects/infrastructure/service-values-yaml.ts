import { dump } from 'js-yaml';
import { escapeRegex } from 'src/_utils/functions/escape-regex.function';
import { agentName } from 'src/_utils/functions/project-keys.function';
import { ServicePort, ServiceSpec, Size } from '../project.types';
import {
  AGENT_MEMORY_MI,
  CODE_REQUESTS,
  CPU_BURST,
  IMAGE_REQUESTS,
  SERVICE_SIZES,
} from '../sizes';

/** `repository:tag`; the colon of a registry port (`host:5000/app:1`) is not the tag's. */
export const splitImage = (
  image: string,
): { repository: string; tag: string } => {
  const colon = image.lastIndexOf(':');
  return { repository: image.slice(0, colon), tag: image.slice(colon + 1) };
};

const resources = (
  size: Size,
  requests: typeof CODE_REQUESTS,
  extraMemoryMi = 0,
) => {
  const { memoryMi, cpuMillis } = SERVICE_SIZES[size];
  return {
    requests: {
      cpu: `${requests[size].cpuMillis}m`,
      memory: `${requests[size].memoryMi}Mi`,
    },
    limits: {
      cpu: `${cpuMillis * CPU_BURST}m`,
      memory: `${memoryMi + extraMemoryMi}Mi`,
    },
  };
};

/** The first port answers at `<service>--<project>`, the others at `<service>-<port>--<project>`. */
export const portHost = (
  projectId: string,
  service: string,
  ports: ServicePort[],
  port: ServicePort,
  previewDomain: string,
): string => {
  const label = port === ports[0] ? service : `${service}-${port.name}`;
  return `${label}--${projectId}.${previewDomain}`;
};

/** values.yaml of helm-chart-service-template (kubernetes repo). No env value: the repo is not secret. */
export const imageValuesYaml = (
  projectId: string,
  service: ServiceSpec & { image: string },
  previewDomain: string,
): string => {
  return dump({
    project: { id: projectId },
    name: service.name,
    image: splitImage(service.image),
    ...(service.command.length && { command: service.command }),
    ...(service.args.length && { args: service.args }),
    ports: service.ports.map((port) => ({
      name: port.name,
      port: port.port,
      ...(port.public && {
        host: portHost(
          projectId,
          service.name,
          service.ports,
          port,
          previewDomain,
        ),
      }),
    })),
    links: service.links,
    ...(service.envNames.length && {
      secretEnv: { vaultKey: `services/${service.name}` },
    }),
    ...(service.volume && { volume: service.volume }),
    resources: resources(service.size, IMAGE_REQUESTS),
  });
};

/** A code service's folder, StatefulSet and Service: `agent-<name>`, so an image can never take it. */
export const manifestName = ({
  name,
  image,
}: Pick<ServiceSpec, 'name' | 'image'>): string =>
  image ? name : agentName(name);

/** Every deployment and branch of the service: `<id or branch>--<service>--<project>`. */
export const agentValuesYaml = (
  project: { id: string; organizationId: string; overlayEnabled: boolean },
  service: ServiceSpec,
  config: { previewDomain: string; backendUrl: string },
): string =>
  dump({
    project: { id: project.id },
    name: manifestName(service),
    // The chart runs its own pinned deploy-agent image: one version for every project.
    agent: true,
    ports: [
      {
        name: 'http',
        port: 80,
        hostRegexp: `^[a-z0-9-]+--${service.name}--${project.id}\\.${escapeRegex(config.previewDomain)}$`,
      },
      { name: 'api', port: 8080 },
    ],
    env: {
      DEVVER_PROJECT_ID: project.id,
      DEVVER_ORGANIZATION_ID: project.organizationId,
      DEVVER_SERVICE_NAME: service.name,
      DEVVER_PREVIEW_DOMAIN: config.previewDomain,
      ...(project.overlayEnabled && {
        DEVVER_WIDGET_URL:
          'https://cdn.jsdelivr.net/gh/Devver-Inc/overlay@dev/public/devver-overlay.iife.js', // TODO: change to main when ready
      }),
      DEVVER_BACKEND_URL: config.backendUrl,
    },
    // DEVVER_SECRET, the same as the git pod's.
    secretEnv: { vaultKey: 'app' },
    resources: resources(service.size, CODE_REQUESTS, AGENT_MEMORY_MI),
  });
