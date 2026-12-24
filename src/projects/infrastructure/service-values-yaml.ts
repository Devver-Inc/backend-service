import { dump } from 'js-yaml';
import { ImageServiceSpec, ServicePort } from '../project.types';
import { CPU_BURST, SERVICE_SIZES } from '../sizes';

/** `repository:tag`; the colon of a registry port (`host:5000/app:1`) is not the tag's. */
const splitImage = (image: string): { repository: string; tag: string } => {
  const colon = image.lastIndexOf(':');
  return { repository: image.slice(0, colon), tag: image.slice(colon + 1) };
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
export const serviceValuesYaml = (
  projectId: string,
  service: ImageServiceSpec,
  previewDomain: string,
): string => {
  const { memoryMi, cpuMillis } = SERVICE_SIZES[service.size];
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
    resources: {
      requests: { cpu: `${cpuMillis}m`, memory: `${memoryMi}Mi` },
      limits: { cpu: `${cpuMillis * CPU_BURST}m`, memory: `${memoryMi}Mi` },
    },
  });
};
