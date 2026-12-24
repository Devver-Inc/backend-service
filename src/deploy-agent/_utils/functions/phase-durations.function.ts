/** Milliseconds of each phase the agent reported as ended. */
export const phaseDurations = (stream: string): Record<string, number> =>
  Object.fromEntries(
    [...stream.matchAll(/"phase":"([a-z]+)","durationMs":(\d+)/g)].map(
      ([, phase, ms]) => [phase, Number(ms)],
    ),
  );
