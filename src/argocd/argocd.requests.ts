import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import { ArgoCdApplicationStatus } from './_utils/types/argocd.types';

@Injectable()
export class ArgoCdRequests {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(
    private readonly httpService: HttpService,
    configService: ConfigService<EnvironmentVariables, true>,
  ) {
    const argoCdConfig = configService.get('ARGOCD');
    this.baseUrl = argoCdConfig.ARGOCD_BASE_URL;
    this.apiKey = argoCdConfig.ARGOCD_API_KEY;
  }

  private get headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}` };
  }

  async getApplicationStatus(
    appName: string,
  ): Promise<ArgoCdApplicationStatus> {
    const { data } = await firstValueFrom(
      this.httpService.get<ArgoCdApplicationStatus>(
        `${this.baseUrl}/api/v1/applications/${encodeURIComponent(appName)}`,
        { headers: this.headers },
      ),
    );
    return data;
  }

  sync = (appName: string): Promise<void> =>
    firstValueFrom(
      this.httpService.post(
        `${this.baseUrl}/api/v1/applications/${encodeURIComponent(appName)}/sync`,
        {},
        { headers: this.headers },
      ),
    ).then(() => {});

  runResourceAction = (
    appName: string,
    resource: ArgoResourceRef,
    action: string,
  ): Promise<void> =>
    firstValueFrom(
      this.httpService.post(
        `${this.baseUrl}/api/v1/applications/${encodeURIComponent(appName)}/resource/actions/v2`,
        { name: appName, ...resource, action },
        { headers: this.headers },
      ),
    ).then(() => {});

  /** Pods (with their owning ReplicaSet) and other live resources of an Application. */
  getResourceTree = async (
    appName: string,
  ): Promise<
    {
      kind: string;
      name: string;
      namespace: string;
      parentRefs?: { kind: string; name: string }[];
    }[]
  > => {
    const { data } = await firstValueFrom(
      this.httpService.get<{ nodes: [] }>(
        `${this.baseUrl}/api/v1/applications/${encodeURIComponent(appName)}/resource-tree`,
        { headers: this.headers },
      ),
    );
    return data.nodes ?? [];
  };

  deleteResource = (
    appName: string,
    resource: ArgoResourceRef,
  ): Promise<void> =>
    firstValueFrom(
      this.httpService.delete(
        `${this.baseUrl}/api/v1/applications/${encodeURIComponent(appName)}/resource`,
        {
          // The Argo API answers 415 to a DELETE without a JSON content type.
          headers: { ...this.headers, 'Content-Type': 'application/json' },
          params: resource,
        },
      ),
    ).then(() => {});

  /** Also says why a container never started (image not found, secret missing). */
  getPodLogs = async (
    appName: string,
    pod: { namespace: string; podName: string; container: string },
    tailLines: number,
  ): Promise<string> => {
    const { data } = await firstValueFrom(
      this.httpService.get<string>(
        `${this.baseUrl}/api/v1/applications/${encodeURIComponent(appName)}/logs`,
        {
          headers: this.headers,
          params: { ...pod, tailLines, follow: false },
          // One JSON object per line, not a JSON document.
          responseType: 'text',
          timeout: 15_000,
        },
      ),
    );
    return parsePodLogs(data);
  };

  getResourceManifest = async (
    appName: string,
    resource: ArgoResourceRef,
  ): Promise<Record<string, any>> => {
    const { data } = await firstValueFrom(
      this.httpService.get<{ manifest: string }>(
        `${this.baseUrl}/api/v1/applications/${encodeURIComponent(appName)}/resource`,
        { headers: this.headers, params: resource },
      ),
    );
    return JSON.parse(data.manifest);
  };
}

/** The stream ends with an empty line marked `last`. */
export const parsePodLogs = (stream: string): string =>
  stream
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const { result, error } = JSON.parse(line) as {
        result?: { content: string; last: boolean };
        error?: { message: string };
      };
      if (error) throw new Error(error.message);
      return result;
    })
    .filter((entry) => entry && !entry.last)
    .map((entry) => `${entry!.content}\n`)
    .join('');

export interface ArgoResourceRef {
  namespace: string;
  resourceName: string;
  group: string;
  version: string;
  kind: string;
}
