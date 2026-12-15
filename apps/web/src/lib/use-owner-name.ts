"use client";

import { useEffect, useState } from "react";
import { readResource } from "@/lib/read-resource";

/** Every reader of /auth/me uses this timeout, so readers at the same moment share one request. */
export const OWNER_READ_MS = 8_000;

/** The name the owner chose for the profile; the account menu reads the same answer. */
export function useOwnerName(apiUrl: string, enabled = true): string {
  const [name, setName] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    readResource<{ user?: { displayName?: string; email?: string } }>(`${apiUrl}/api/v1/auth/me`, OWNER_READ_MS)
      .then((value) => {
        const chosen = value.user?.displayName?.trim() || "";
        // "Local Owner" is the name of the first setup, not a name a person chose.
        if (!stopped) setName(chosen && chosen !== "Local Owner" ? chosen.split(/\s+/)[0] : "");
      })
      .catch(() => {});
    return () => { stopped = true; };
  }, [apiUrl, enabled]);
  return name;
}

/** Good morning, good afternoon or good evening, by the clock of this computer. */
export function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}
