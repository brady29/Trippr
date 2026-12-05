/**
 * Log levels as Cloud Logging reads them: it takes `severity` (WARNING, ERROR...) from each JSON line, and pino's
 * numeric `level` alone leaves every entry at DEFAULT, so a severity filter finds nothing.
 */
const SEVERITY: Record<string, string> = { trace: "DEBUG", debug: "DEBUG", info: "INFO", warn: "WARNING", error: "ERROR", fatal: "CRITICAL" };
export const cloudSeverity = (label: string, level: number) => ({ level, severity: SEVERITY[label] ?? "DEFAULT" });
