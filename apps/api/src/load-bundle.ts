/**
 * The data load job: puts the newest passing bundle from the data pipeline into the graph.
 * Runs as a Cloud Run Job from the API image (`node dist/load-bundle.js`) because the database is only
 * reachable inside the VPC; locally: `pnpm db:load-bundle --bundle pipelines/out/bundles`.
 */
import { loadConfig } from "./config";
import { parseArgs, runLoadJob, USAGE, type JobDeps } from "./services/catalogue/job";
import { resolveStayPriceSource } from "./services/hotels/provider";
import { notifierFromConfig } from "./services/notify/service";

/**
 * Stay price watches are checked after a load that brings stay data, when the job has the API's settings
 * (web push keys, the bot, Postmark). Without them (a bare local run), the load goes ahead and watches wait.
 */
function stayWatches(): JobDeps["stayWatches"] {
  try {
    const config = loadConfig();
    return { notifier: (repos) => notifierFromConfig(config, repos.notify), source: (repos) => resolveStayPriceSource(config, repos) };
  } catch (error) {
    console.log(`stay price watches not checked: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    return undefined;
  }
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
  } else {
    const watches = args.dryRun ? undefined : stayWatches();
    const { exitCode } = await runLoadJob(args, watches ? { stayWatches: watches } : {});
    process.exitCode = exitCode;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
