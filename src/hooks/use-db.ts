import { useSyncExternalStore } from "react";
import { snapshot, subscribe } from "@/services";

export function useDb() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
