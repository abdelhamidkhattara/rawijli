import type { AppState } from "@/shared/types/domain";

const listeners = new Set<() => void>();

export function emptyState(): AppState {
  return {
    version: 2,
    users: [],
    workspaces: [],
    subscriptions: [],
    connections: [],
    campaigns: [],
    adSets: [],
    ads: [],
    series: {},
    freelancers: [],
    jobs: [],
    proposals: [],
    invitations: [],
    contracts: [],
    grants: [],
    approvals: [],
    calendar: [],
    creatives: [],
    chats: [],
    threads: [],
    messages: [],
    deliverables: [],
    disputes: [],
    notifications: [],
    reports: [],
    transactions: [],
    auditLogs: [],
  };
}

let memory: AppState = emptyState();
let cache: AppState = memory;

function clone<T>(v: T): T {
  return structuredClone(v);
}

function commit() {
  cache = clone(memory);
  listeners.forEach((fn) => fn());
}

export function hydrate(next: Partial<AppState>) {
  memory = { ...emptyState(), ...next, version: Number(next.version ?? 2) };
  commit();
  return memory;
}

export function mutate(recipe: (draft: AppState) => void) {
  recipe(memory);
  commit();
  return memory;
}

export function loadState(): AppState {
  return memory;
}

export function snapshot(): AppState {
  return cache;
}

export function resetDb() {
  memory = emptyState();
  commit();
}

export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
