"use client";

import App from "@/components/App";
import type { PageProps } from "../Shell";

/** The original CDR Purefier console (Vicidial CDR scrubbing, health, real-time and prediction), embedded in the new shell. */
export default function CdrAnalytics(_: PageProps) {
  return <App embedded />;
}
