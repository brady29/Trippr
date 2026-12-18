/** Shared by the fixture (in the browser workers) and the reporter. No imports, so the reporter loads nothing else. */

export type Severity = "high" | "medium" | "low";

export interface Finding {
  severity: Severity;
  /** A stable key for grouping the same problem across steps and devices. */
  kind: string;
  message: string;
  /** A few examples (element names, cut-off text, failing URLs). */
  samples?: string[];
}

export interface StepRecord {
  index: number;
  title: string;
  ok: boolean;
  error?: string;
  url: string;
  ms: number;
  screenshot?: string;
  findings: Finding[];
}

export interface JourneyRecord {
  journey: string;
  device: string;
  viewport: { width: number; height: number } | null;
  isMobile: boolean;
  steps: StepRecord[];
}

export const STEPS_ATTACHMENT = "usertest-steps";
