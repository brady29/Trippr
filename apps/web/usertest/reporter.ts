import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from "@playwright/test/reporter";
import { STEPS_ATTACHMENT, type Finding, type JourneyRecord, type Severity } from "./types";

/**
 * Writes usertest-results/report.md (for people and agents to read),
 * report.json (the same, as data) and screenshots/<device>/<journey>/NN-step.png.
 */
interface Options {
  outputFolder?: string;
}

interface Run extends JourneyRecord {
  status: TestResult["status"];
  error?: string;
  skipped?: string;
}

const ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const LABEL: Record<Severity, string> = { high: "High", medium: "Medium", low: "Low" };
const PER_PAGE = /^(sideways-scroll|tap-target|no-accessible-name|text-cut-short|broken-image|tiny-text)/;

export default class UserTestReporter implements Reporter {
  private readonly out: string;
  private config!: FullConfig;
  private readonly runs: Run[] = [];
  private started = new Date();

  constructor(opts: Options = {}) {
    this.out = resolve(opts.outputFolder ?? "usertest-results");
  }

  onBegin(config: FullConfig, _suite: Suite) {
    this.config = config;
    this.started = new Date();
    for (const f of ["screenshots", "report.md", "report.json"]) rmSync(join(this.out, f), { recursive: true, force: true });
    mkdirSync(this.out, { recursive: true });
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const att = result.attachments.find((a) => a.name === STEPS_ATTACHMENT && a.body);
    const project = test.parent.project()?.name ?? "default";
    const base: JourneyRecord = att
      ? (JSON.parse(att.body!.toString()) as JourneyRecord)
      : { journey: test.titlePath().slice(3).join(" › "), device: project, viewport: null, isMobile: false, steps: [] };
    const run: Run = { ...base, status: result.status };
    if (result.status === "skipped") run.skipped = test.annotations.find((a) => a.type === "skip")?.description ?? "skipped";
    if (result.error?.message) run.error = result.error.message.split("\n")[0]!.slice(0, 300);
    // Keep the screenshots under stable names.
    const dir = join(this.out, "screenshots", run.device, slug(run.journey));
    for (const step of run.steps) {
      if (!step.screenshot || !existsSync(step.screenshot)) continue;
      mkdirSync(dir, { recursive: true });
      const to = join(dir, basename(step.screenshot));
      copyFileSync(step.screenshot, to);
      step.screenshot = relative(this.out, to);
    }
    this.runs.push(run);
  }

  async onEnd(result: FullResult) {
    const runs = this.runs.sort((a, b) => a.journey.localeCompare(b.journey) || a.device.localeCompare(b.device));
    const meta = this.config.metadata as { target?: string; mode?: string };
    writeFileSync(join(this.out, "report.json"), JSON.stringify({ target: meta.target, mode: meta.mode, startedAt: this.started.toISOString(), status: result.status, runs }, null, 2));
    writeFileSync(join(this.out, "report.md"), this.markdown(runs, meta, result));
    console.log(`\nUser test report: ${join(this.out, "report.md")}`);
  }

  private markdown(runs: Run[], meta: { target?: string; mode?: string }, result: FullResult) {
    const lines: string[] = [];
    const ran = runs.filter((r) => r.status !== "skipped");
    const steps = ran.flatMap((r) => r.steps);
    const failed = steps.filter((s) => !s.ok).length;
    const devices = Array.from(new Set(ran.map((r) => `${r.device}${r.viewport ? ` (${r.viewport.width}×${r.viewport.height}${r.isMobile ? ", touch" : ""})` : ""}`)));
    lines.push("# Trippr user test", "");
    lines.push(`- **Target:** ${meta.target} (${meta.mode === "remote" ? "deployed copy, look-around journeys only" : "local throwaway stack"})`);
    lines.push(`- **When:** ${this.started.toISOString().replace("T", " ").slice(0, 16)} UTC`);
    lines.push(`- **Devices:** ${devices.join(", ") || "none"}`);
    lines.push(`- **Journeys:** ${ran.length} run, ${runs.length - ran.length} skipped. **Steps:** ${steps.length - failed} done, ${failed} couldn't be done. Overall: ${result.status}.`);
    lines.push("");

    // Everything found, grouped so the same problem on many steps reads once.
    type Group = { f: Finding; where: Set<string>; devices: Set<string>; samples: Set<string> };
    const groups = new Map<string, Group>();
    for (const r of ran) {
      for (const s of r.steps) {
        for (const f of s.findings) {
          const path = safePath(s.url);
          const key = PER_PAGE.test(f.kind) ? `${f.kind}|${path}` : `${f.kind}|${f.message.replace(/\d+(\.\d+)?/g, "#")}`;
          const g = groups.get(key) ?? { f, where: new Set(), devices: new Set(), samples: new Set() };
          if (ORDER[f.severity] < ORDER[g.f.severity]) g.f = f;
          g.where.add(`${r.journey} › ${s.title}`);
          g.devices.add(r.device);
          for (const x of f.samples ?? []) if (g.samples.size < 5) g.samples.add(x);
          groups.set(key, g);
        }
      }
      if (r.error && r.status !== "passed") {
        const key = `journey-error|${r.journey}|${r.device}`;
        groups.set(key, { f: { severity: "high", kind: "journey-error", message: `The journey stopped: ${r.error}` }, where: new Set([r.journey]), devices: new Set([r.device]), samples: new Set() });
      }
    }
    const sorted = Array.from(groups.values()).sort((a, b) => ORDER[a.f.severity] - ORDER[b.f.severity] || b.where.size - a.where.size);
    lines.push("## What a user would hit", "");
    if (!sorted.length) lines.push("Nothing: every step worked and no check found a problem.", "");
    for (const g of sorted) {
      const path = PER_PAGE.test(g.f.kind) ? ` on ${safePath(firstUrl(runs, g))}` : "";
      lines.push(`- **${LABEL[g.f.severity]}** (${Array.from(g.devices).join(", ")}): ${g.f.message}${path}. Seen in ${g.where.size} step${g.where.size === 1 ? "" : "s"}: ${Array.from(g.where).slice(0, 3).join("; ")}${g.where.size > 3 ? "; …" : ""}.`);
      for (const x of g.samples) lines.push(`  - ${x}`);
    }
    lines.push("");

    lines.push("## Journeys, step by step", "");
    for (const r of runs) {
      lines.push(`### ${r.journey} (${r.device})`, "");
      if (r.status === "skipped") {
        lines.push(`Skipped: ${r.skipped}.`, "");
        continue;
      }
      if (!r.steps.length) {
        lines.push(`No steps recorded. ${r.error ?? ""}`, "");
        continue;
      }
      lines.push("| # | Step | Result | Screen |", "| --- | --- | --- | --- |");
      for (const s of r.steps) {
        const result = s.ok ? `done, ${(s.ms / 1000).toFixed(1)} s` : `**couldn't:** ${escape(s.error ?? "")}`;
        const shot = s.screenshot ? `[${String(s.index).padStart(2, "0")}](${s.screenshot.split("\\").join("/")})` : "";
        lines.push(`| ${s.index} | ${escape(s.title)} | ${result} | ${shot} |`);
      }
      const notes = r.steps.flatMap((s) => s.findings.filter((f) => !f.kind.startsWith("step-failed")).map((f) => `- Step ${s.index}, ${LABEL[f.severity].toLowerCase()}: ${f.message}`));
      if (notes.length) lines.push("", ...Array.from(new Set(notes)));
      if (r.error && r.status !== "passed") lines.push("", `The journey stopped: ${r.error}`);
      lines.push("");
    }
    return lines.join("\n");
  }
}

function firstUrl(runs: Run[], g: { where: Set<string> }) {
  for (const r of runs) for (const s of r.steps) if (g.where.has(`${r.journey} › ${s.title}`)) return s.url;
  return "";
}

function safePath(url: string) {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function escape(s: string) {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function slug(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}
