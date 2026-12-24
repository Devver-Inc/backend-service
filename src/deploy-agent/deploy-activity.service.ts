import { Injectable, Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { failedStage } from './_utils/functions/failed-stage.function';
import { lastSseEvent } from './_utils/functions/last-sse-event.function';
import { phaseDurations } from './_utils/functions/phase-durations.function';
import { DeploymentRunsRepository } from './deployment-runs.repository';

export interface RunningDeploy {
  projectId: string;
  deploymentId: string;
  serviceName: string;
  commit: string;
  branch: string | null;
  amended: boolean;
  stage: string;
  startedAt: Date;
}

/**
 * The deploys in progress, and the projects where something just changed.
 * shortcut: kept in this process, move it to a shared store with a second replica.
 */
@Injectable()
export class DeployActivityService {
  private readonly logger = new Logger(DeployActivityService.name);
  private readonly running = new Set<RunningDeploy>();
  readonly changes = new Subject<string>();

  constructor(private readonly runs: DeploymentRunsRepository) {}

  changed = (projectId: string): void => this.changes.next(projectId);

  inProgress = (projectId: string): RunningDeploy[] =>
    [...this.running].filter((deploy) => deploy.projectId === projectId);

  start = (
    deploy: Omit<RunningDeploy, 'stage' | 'startedAt'>,
  ): RunningDeploy => {
    const running = { ...deploy, stage: 'checkout', startedAt: new Date() };
    this.running.add(running);
    this.changed(deploy.projectId);
    return running;
  };

  progress = (deploy: RunningDeploy, stream: string): void => {
    const stage = failedStage(stream);
    if (stage === deploy.stage) return;
    deploy.stage = stage;
    this.changed(deploy.projectId);
  };

  /** Statistics only: a failure to store them never fails a deploy. */
  end = async (deploy: RunningDeploy, stream: string): Promise<void> => {
    this.running.delete(deploy);
    const last = lastSseEvent(stream);
    const succeeded = last?.event === 'done';
    await this.runs
      .create({
        ...deploy,
        succeeded,
        stage: succeeded ? null : failedStage(stream),
        code: succeeded
          ? null
          : ((last?.data as { code?: string } | undefined)?.code ??
            'AGENT_STREAM_ERROR'),
        phases: phaseDurations(stream),
        durationMs: Date.now() - deploy.startedAt.getTime(),
      })
      .catch((error: unknown) =>
        this.logger.error(`run of ${deploy.deploymentId} not stored`, error),
      );
    this.changed(deploy.projectId);
  };
}
