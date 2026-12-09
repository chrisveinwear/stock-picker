import { NextResponse } from "next/server";
import { getJobHealth } from "@/lib/job-status";

export const dynamic = "force-dynamic";

/** Health of each scheduled job, for the app-wide banner. Reads status files only. */
export async function GET() {
  const jobs = getJobHealth();
  return NextResponse.json({
    jobs,
    problems: jobs.filter((job) => job.problem).map((job) => ({ key: job.key, state: job.state, problem: job.problem })),
  });
}
