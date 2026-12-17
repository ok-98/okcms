import { createHostedApp, type HostedEnv } from "@okcms/server";

// Static admin files are served by Cloudflare before this runs (see runWorkerFirst).
export default {
  fetch: (req: Request, env: HostedEnv) => createHostedApp(env).fetch(req),
};
