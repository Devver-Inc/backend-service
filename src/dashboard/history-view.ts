import type {
  IncidentDto,
  PointDto,
  ServiceSeriesDto,
} from './_utils/dto/dashboard.dto';
import { ServiceIndex, serviceKey, ServiceRef } from './metric-queries';
import type { Series } from './prometheus.requests';
import type { UsageHour } from './usage-hour.schema';
import type { UsageHoursRepository } from './usage-hours.repository';

const HOUR_MS = 3600_000;
const MI = 1024 ** 2;

/** Hours in a row are one incident. Expects the latest first, and answers so. */
export const incidentsOf = (
  hours: Pick<
    UsageHour,
    'service' | 'hour' | 'upMinutes' | 'expectedMinutes'
  >[],
): IncidentDto[] => {
  const incidents: IncidentDto[] = [];
  const open = new Map<string, IncidentDto>();
  for (const { service, hour, upMinutes, expectedMinutes } of hours) {
    const downMinutes = expectedMinutes - upMinutes;
    const later = open.get(service);
    if (later && later.from.getTime() === hour.getTime() + HOUR_MS) {
      later.from = hour;
      later.downMinutes += downMinutes;
      continue;
    }
    const incident = {
      service,
      from: hour,
      to: new Date(hour.getTime() + HOUR_MS),
      downMinutes,
    };
    open.set(service, incident);
    incidents.push(incident);
  }
  return incidents;
};

type Field =
  | 'memory'
  | 'agentMemory'
  | 'cpu'
  | 'agentCpu'
  | 'requests'
  | 'errors';

export const seriesFromMetrics = (
  services: ServiceRef[],
  index: ServiceIndex,
  series: Record<Field, Series[]>,
): ServiceSeriesDto[] => {
  const values = new Map<string, Map<number, Partial<Record<Field, number>>>>();
  for (const [field, all] of Object.entries(series) as [Field, Series[]][]) {
    for (const { labels, points } of all) {
      const key = index.find(labels);
      if (!key) continue;
      const times =
        values.get(key) ?? new Map<number, Partial<Record<Field, number>>>();
      values.set(key, times);
      for (const [at, value] of points) {
        const point = times.get(at) ?? {};
        point[field] = (point[field] ?? 0) + value;
        times.set(at, point);
      }
    }
  }
  return services.map(({ projectId, name }) => ({
    service: name,
    points: [...(values.get(serviceKey(projectId, name)) ?? [])]
      .sort(([a], [b]) => a - b)
      .map(
        ([at, point]): PointDto => ({
          at: new Date(at * 1000),
          memoryMi: Math.round(
            Math.max(0, (point.memory ?? 0) - (point.agentMemory ?? 0)) / MI,
          ),
          cpuMillis: Math.round(
            Math.max(0, (point.cpu ?? 0) - (point.agentCpu ?? 0)) * 1000,
          ),
          requests: Math.round(point.requests ?? 0),
          errors: Math.round(point.errors ?? 0),
        }),
      ),
  }));
};

export const seriesFromHours = (
  services: ServiceRef[],
  rows: Awaited<ReturnType<UsageHoursRepository['series']>>,
): ServiceSeriesDto[] =>
  services.map(({ name }) => ({
    service: name,
    points: rows
      .filter(({ _id }) => _id.service === name)
      .map(
        (row): PointDto => ({
          at: row._id.at,
          memoryMi: Math.round((row.memoryGiHours / row.hours) * 1024),
          cpuMillis: Math.round((row.cpuHours / row.hours) * 1000),
          requests: row.requests,
          errors: row.errorCount,
        }),
      ),
  }));
