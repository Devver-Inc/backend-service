import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import {
  agentToken,
  agentUrl,
} from 'src/_utils/functions/project-keys.function';
import {
  AgentError,
  DeploymentAction,
  DeploymentStatus,
  PutDeploymentBody,
} from './_utils/types/agent.types';

const REQUEST_TIMEOUT_MS = 30_000;

@Injectable()
export class DeployAgentRequests {
  private readonly secret: string;

  constructor(configService: ConfigService<EnvironmentVariables, true>) {
    this.secret = configService.get('DEPLOY_AGENT').DEPLOY_AGENT_SECRET;
  }

  // The git pod.

  putRepo = (projectId: string, name: string): Promise<void> =>
    this.call(agentUrl(projectId), projectId, 'POST', `/repos/${name}`).then(
      () => {},
    );

  health = (projectId: string): Promise<boolean> =>
    this.call(agentUrl(projectId), projectId, 'GET', '/health').then(
      () => true,
      () => false,
    );

  parentOf = (
    projectId: string,
    repo: string,
    body: {
      commit: string;
      candidates: { deploymentId: string; commit: string }[];
    },
  ): Promise<{ parentDeploymentId: string | null }> =>
    this.call(
      agentUrl(projectId),
      projectId,
      'POST',
      `/repos/${repo}/parent`,
      body,
    ).then((res) => res.json());

  mergeCommits = (
    projectId: string,
    repo: string,
    first: string,
    second: string,
  ): Promise<{ commit: string }> =>
    this.call(agentUrl(projectId), projectId, 'POST', `/repos/${repo}/merge`, {
      first,
      second,
    }).then((res) => res.json());

  // The pod of one code service.

  listDeployments = (
    projectId: string,
    service: string,
  ): Promise<DeploymentStatus[]> =>
    this.call(
      agentUrl(projectId, service),
      projectId,
      'GET',
      '/deployments',
    ).then((res) => res.json());

  deleteDeployment = (
    projectId: string,
    service: string,
    id: string,
  ): Promise<void> =>
    this.call(
      agentUrl(projectId, service),
      projectId,
      'DELETE',
      `/deployments/${id}`,
    ).then(() => {});

  control = (
    projectId: string,
    service: string,
    id: string,
    action: DeploymentAction,
  ): Promise<void> =>
    this.call(
      agentUrl(projectId, service),
      projectId,
      'POST',
      `/deployments/${id}/${action}`,
    ).then(() => {});

  getLogs = (
    projectId: string,
    service: string,
    id: string,
    tail: number,
  ): Promise<string> =>
    this.call(
      agentUrl(projectId, service),
      projectId,
      'GET',
      `/deployments/${id}/logs?tail=${tail}`,
    ).then((res) => res.text());

  putDeployment = (
    projectId: string,
    service: string,
    id: string,
    body: PutDeploymentBody,
  ): Promise<Response> =>
    this.call(
      agentUrl(projectId, service),
      projectId,
      'PUT',
      `/deployments/${id}`,
      body,
      false,
    );

  /**
   * Passes the agent's own status and `{ code, message, logs }` through. A
   * 5xx or an auth failure from the agent becomes 502, so it never reads as
   * the caller's fault.
   */
  private async call(
    baseUrl: string,
    projectId: string,
    method: string,
    path: string,
    body?: unknown,
    timeout = true,
  ): Promise<Response> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'x-devver-secret': agentToken(this.secret, projectId),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeout ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
    }).catch(() => {
      throw new ServiceUnavailableException({
        code: 'AGENT_UNREACHABLE',
        message: 'Deploy agent unreachable',
      });
    });
    if (res.ok) return res;

    const error: AgentError = await res
      .json()
      .catch(() => ({ code: 'AGENT_ERROR', message: res.statusText }));
    const status =
      res.status >= 500 || res.status === 401 || res.status === 403
        ? HttpStatus.BAD_GATEWAY
        : res.status;
    throw new HttpException(error, status);
  }
}
