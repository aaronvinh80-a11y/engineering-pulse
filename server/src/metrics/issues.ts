import type { Issue } from './types.js';
import { HOUR_MS, inWindow, type Window } from './window.js';

export interface IssueWindowFacts {
  readonly opened: number;
  readonly closed: number;
  readonly timeToCloseHours: readonly number[];
  readonly backlog: number;
  readonly negativeTimeToClose: number;
}

/** PLAN.md §4 "Issues" for one window. Pure; `issues` are pre-filtered. */
export function issueFacts(issues: readonly Issue[], window: Window): IssueWindowFacts {
  let opened = 0;
  let closed = 0;
  let backlog = 0;
  let negativeTimeToClose = 0;
  const timeToCloseHours: number[] = [];
  for (const issue of issues) {
    if (inWindow(issue.createdAt, window)) opened += 1;
    if (issue.closedAt !== null && inWindow(issue.closedAt, window)) {
      closed += 1;
      const duration = (issue.closedAt - issue.createdAt) / HOUR_MS;
      if (duration >= 0) timeToCloseHours.push(duration);
      else negativeTimeToClose += 1;
    }
    if (issue.createdAt < window.end && (issue.closedAt === null || issue.closedAt >= window.end)) {
      backlog += 1;
    }
  }
  return { opened, closed, timeToCloseHours, backlog, negativeTimeToClose };
}
