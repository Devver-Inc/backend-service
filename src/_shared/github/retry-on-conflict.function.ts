import { setTimeout as sleep } from 'node:timers/promises';

const ATTEMPTS = 6;

/** Every write is a commit on one branch: two at once, and GitHub refuses one with a 409. */
export const retryOnConflict = async <T>(
  work: () => Promise<T>,
  pauseMs = 300,
): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const { status } = error as { status?: number };
      if (status !== 409 || attempt === ATTEMPTS) throw error;
      await sleep(attempt * pauseMs * (0.5 + Math.random()));
    }
  }
};
