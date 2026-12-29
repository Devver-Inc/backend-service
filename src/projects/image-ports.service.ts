import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { splitImage } from './infrastructure/service-values-yaml';

type Registry = { api: string; token?: string; service?: string };
type Manifest = {
  manifests?: {
    digest: string;
    platform?: { os: string; architecture: string };
  }[];
  config?: { digest: string; size: number };
};
type ImageConfig = {
  config?: { ExposedPorts?: Record<string, unknown> };
};

const DOCKER_HUB = 'docker.io';
// A fixed list: an address chosen by the user could be one of our internal network.
const REGISTRIES = new Map<string, Registry>([
  [
    DOCKER_HUB,
    {
      api: 'https://registry-1.docker.io',
      token: 'https://auth.docker.io/token',
      service: 'registry.docker.io',
    },
  ],
  [
    'ghcr.io',
    {
      api: 'https://ghcr.io',
      token: 'https://ghcr.io/token',
      service: 'ghcr.io',
    },
  ],
  [
    'quay.io',
    {
      api: 'https://quay.io',
      token: 'https://quay.io/v2/auth',
      service: 'quay.io',
    },
  ],
  [
    'registry.gitlab.com',
    {
      api: 'https://registry.gitlab.com',
      token: 'https://gitlab.com/jwt/auth',
      service: 'container_registry',
    },
  ],
  ['mcr.microsoft.com', { api: 'https://mcr.microsoft.com' }],
]);
const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');
const TIMEOUT_MS = 10_000;
const MAX_CONFIG_BYTES = 1024 * 1024;

@Injectable()
export class ImagePortsService {
  /** The TCP ports the image declares (EXPOSE), lowest first; empty when it declares none. */
  read = async (image: string): Promise<number[]> => {
    const { registry, repository, tag } = parseImage(image);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const headers = await authorize(registry, repository, signal);
    const get = <T>(path: string): Promise<T> =>
      getJson<T>(`${registry.api}/v2/${repository}/${path}`, headers, signal);

    let manifest = await get<Manifest>(`manifests/${tag}`);
    if (manifest.manifests) {
      const target =
        manifest.manifests.find(
          ({ platform }) =>
            platform?.os === 'linux' && platform.architecture === 'amd64',
        ) ?? manifest.manifests[0];
      if (!target) throw imageNotFound();
      manifest = await get<Manifest>(`manifests/${target.digest}`);
    }
    if (!manifest.config || manifest.config.size > MAX_CONFIG_BYTES) {
      throw registryUnavailable();
    }
    const { config } = await get<ImageConfig>(
      `blobs/${manifest.config.digest}`,
    );
    return exposedTcpPorts(config?.ExposedPorts ?? {});
  };
}

/** `postgres:17` is `library/postgres` on Docker Hub; a first part with a dot or a port is a registry. */
const parseImage = (image: string) => {
  const { repository: path, tag } = splitImage(image);
  const [first, ...rest] = path.split('/');
  const named = rest.length > 0 && /[.:]|^localhost$/.test(first);
  const host = named ? first : DOCKER_HUB;
  const name = named ? rest.join('/') : path;
  const registry = REGISTRIES.get(host);
  if (!registry) {
    throw new BadRequestException({
      code: 'REGISTRY_NOT_SUPPORTED',
      message: `The ports of an image of ${host} cannot be read: give them yourself.`,
    });
  }
  return {
    registry,
    tag,
    repository:
      host === DOCKER_HUB && !name.includes('/') ? `library/${name}` : name,
  };
};

const authorize = async (
  { token, service }: Registry,
  repository: string,
  signal: AbortSignal,
): Promise<Record<string, string>> => {
  if (!token || !service) return {};
  const query = new URLSearchParams({
    service,
    scope: `repository:${repository}:pull`,
  });
  const body = await getJson<{ token: string }>(
    `${token}?${query.toString()}`,
    {},
    signal,
  );
  return { Authorization: `Bearer ${body.token}` };
};

const getJson = async <T>(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<T> => {
  let status: number;
  try {
    const response = await fetch(url, {
      headers: { ...headers, Accept: `${MANIFEST_TYPES}, application/json` },
      signal,
    });
    if (response.ok) return (await response.json()) as T;
    status = response.status;
    await response.body?.cancel();
  } catch {
    throw registryUnavailable();
  }
  // Registries answer 401 or 403 as well for an image that does not exist.
  throw [401, 403, 404].includes(status)
    ? imageNotFound()
    : registryUnavailable();
};

const exposedTcpPorts = (exposed: Record<string, unknown>): number[] =>
  Object.keys(exposed)
    .map((key) => key.split('/'))
    .filter(([, protocol = 'tcp']) => protocol === 'tcp')
    .map(([port]) => Number(port))
    .filter((port) => Number.isInteger(port) && port > 0 && port <= 65535)
    .sort((a, b) => a - b);

const imageNotFound = () =>
  new NotFoundException({
    code: 'IMAGE_NOT_FOUND',
    message: 'This image does not exist, or it is private.',
  });

const registryUnavailable = () =>
  new ServiceUnavailableException({
    code: 'REGISTRY_UNAVAILABLE',
    message: 'The registry did not give the ports: retry, or give them.',
  });
