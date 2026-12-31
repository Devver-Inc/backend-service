import { SucceededRun } from '../../deployment-runs.repository';
import { ReplacedCommitDto } from '../dto/responses/get-deployment.dto';

/** The commits a deployment served before `current`, from its runs, latest first. */
export const replacedCommits = (
  runs: SucceededRun[],
  current: string,
): ReplacedCommitDto[] =>
  runs.slice(1).flatMap(({ commit }, i) => {
    const next = runs[i];
    // A redeploy in place keeps its commit, and an amend may bring one back.
    if (commit === next.commit || commit === current) return [];
    const replacedAt = new Date(next.startedAt.getTime() + next.durationMs);
    return [{ commit, replacedAt }];
  });
