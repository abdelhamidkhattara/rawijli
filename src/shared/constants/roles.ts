export const ROLES = ["owner", "freelancer", "admin"] as const;
export type Role = (typeof ROLES)[number];
