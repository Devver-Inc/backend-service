export const DOCKER_HUB = 'docker.io';

/** `repository:tag`; the colon of a registry port (`host:5000/app:1`) is not the tag's. */
export const splitImage = (
  image: string,
): { repository: string; tag: string } => {
  const colon = image.lastIndexOf(':');
  return { repository: image.slice(0, colon), tag: image.slice(colon + 1) };
};

/** `postgres:17` is `library/postgres` on Docker Hub; a first part with a dot or a port is a registry. */
export const parseImage = (
  image: string,
): { host: string; repository: string; tag: string } => {
  const { repository: path, tag } = splitImage(image);
  const [first, ...rest] = path.split('/');
  const named = rest.length > 0 && /[.:]|^localhost$/.test(first);
  const host = named ? first : DOCKER_HUB;
  const name = named ? rest.join('/') : path;
  return {
    host,
    tag,
    repository:
      host === DOCKER_HUB && !name.includes('/') ? `library/${name}` : name,
  };
};
