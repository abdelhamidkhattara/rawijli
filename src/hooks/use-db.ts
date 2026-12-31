"use client";

import { useSyncExternalStore } from "react";
import { snapshot, subscribe } from "@/services";

const serverSnapshot = snapshot;

export function useDb() {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
