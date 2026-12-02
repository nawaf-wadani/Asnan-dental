import type { Config } from "@netlify/functions";
import { importOrderEmails } from "../lib/emailOrders";

/** Every 15 minutes: record new "ASNAN ORDER" emails from the orders inbox in Order history. */
export default async () => {
  const run = await importOrderEmails();
  if (run.error) console.error(run.error);
  else if (run.outcomes.length) console.log("email orders:", JSON.stringify(run.outcomes));
};

export const config: Config = {
  schedule: "*/15 * * * *",
};
