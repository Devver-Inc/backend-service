// 15 characters: a Kubernetes port name, and room left in the preview host's DNS label.
export const PORT_NAME_PATTERN = /^(?!.*--)[a-z]([a-z0-9-]{0,13}[a-z0-9])?$/;
// `deploy-agent` and `agent-*` name the platform's own pods in the namespace.
export const SERVICE_NAME_PATTERN =
  /^(?!deploy-agent$|agent$|agent-)(?!.*--)[a-z]([a-z0-9-]{0,13}[a-z0-9])?$/;
// The tag is required and a digest refused: the chart renders `repository:tag`.
export const IMAGE_PATTERN =
  /^(?=.{1,255}$)[a-z0-9]+((\.|-+)[a-z0-9]+)*(:\d{1,5}(?=\/))?(\/[a-z0-9]+([._-]+[a-z0-9]+)*)*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
// The first part of an image that names a registry: it has a dot or a port.
export const REGISTRY_HOST_PATTERN =
  /^(?=.{1,255}$)(?=.*[.:]|localhost$)[a-z0-9]+((\.|-+)[a-z0-9]+)*(:\d{1,5})?$/;
export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const VOLUME_PATH_PATTERN = /^(?!.*\/\.\.?(\/|$))(\/[A-Za-z0-9._-]+)+$/;
export const VOLUME_SIZE_PATTERN = /^[1-9]\d{0,2}Gi$/;
