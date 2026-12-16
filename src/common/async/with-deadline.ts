export class DeadlineError extends Error {}

/**
 * Rejects when `work` is not done within `deadlineMs`. The work itself keeps
 * going: a caller that answers "retry" must make a repeat harmless.
 */
export function withDeadline<T>(
  work: Promise<T>,
  deadlineMs: number,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new DeadlineError(`not done within ${deadlineMs} ms`)),
      deadlineMs,
    );
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}
