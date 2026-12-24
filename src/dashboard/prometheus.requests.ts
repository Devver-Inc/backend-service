import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from 'src/_utils/config/env.config';

const TIMEOUT_MS = 10_000;

export type Labels = Record<string, string>;

export interface Sample {
  labels: Labels;
  value: number;
}

export interface Series {
  labels: Labels;
  /** Unix seconds, value. */
  points: [number, number][];
}

/** Reads the cluster's Prometheus. No query ever comes from a user. */
@Injectable()
export class PrometheusRequests {
  private readonly url: string;

  constructor(configService: ConfigService<EnvironmentVariables, true>) {
    this.url = configService.get('PROMETHEUS').PROMETHEUS_URL;
  }

  query = async (query: string, at?: Date): Promise<Sample[]> => {
    const result = await this.call<{ value: [number, string] }>('query', {
      query,
      ...(at && { time: String(at.getTime() / 1000) }),
    });
    return result
      .map(({ metric, value }) => ({ labels: metric, value: Number(value[1]) }))
      .filter(({ value }) => Number.isFinite(value));
  };

  range = async (
    query: string,
    from: Date,
    to: Date,
    stepSeconds: number,
  ): Promise<Series[]> => {
    const result = await this.call<{ values: [number, string][] }>(
      'query_range',
      {
        query,
        start: String(from.getTime() / 1000),
        end: String(to.getTime() / 1000),
        step: String(stepSeconds),
      },
    );
    return result.map(({ metric, values }) => ({
      labels: metric,
      points: values
        .map(([at, value]): [number, number] => [at, Number(value)])
        .filter(([, value]) => Number.isFinite(value)),
    }));
  };

  private async call<T>(
    path: string,
    params: Record<string, string>,
  ): Promise<(T & { metric: Labels })[]> {
    const response = await fetch(`${this.url}/api/v1/${path}`, {
      method: 'POST',
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(
        `Prometheus answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
      );
    }
    const { data } = (await response.json()) as {
      data: { result: (T & { metric: Labels })[] };
    };
    return data.result;
  }
}
