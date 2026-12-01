import { isoLocal, now } from "@avs/core";
import { projectPages, projects, projectServers } from "@avs/hosting";
import { projectAddresses } from "../agents/plans.js";

/**
 * The project pages: every company project's public/ folder and server under its own address, on 127.0.0.1 behind
 * the Zentrale's tunnel. Every hour missing addresses are created again; every few seconds the servers follow their
 * projects' commits.
 */
const port = Number(process.argv[2] || 8793);

async function hourly(): Promise<void> {
  const missing = await projectPages.followUp(projectAddresses.createDns, projectAddresses.createMailRoute);
  if (missing.length) process.stdout.write(`${isoLocal(now())} Still without address or contact: ${missing.join(", ")}\n`);
}

let busy = false;
async function manageServers(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await projectServers.round(projects());
  } catch (e) {
    // an error in one project does not stop the others
    process.stdout.write(`${isoLocal(now())} Error: ${String((e as Error).message).slice(0, 200)}\n`);
  } finally {
    busy = false;
  }
}

void hourly().catch(() => undefined);
setInterval(() => void hourly().catch(() => undefined), 3_600_000);
void manageServers();
setInterval(() => void manageServers(), projectServers.CHECK_SECONDS * 1000);
projectPages.pagesServer().listen(port, "127.0.0.1");
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void projectServers.stopAll().finally(() => process.exit(0));
  });
}
