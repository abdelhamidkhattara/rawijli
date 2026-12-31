export const PERMISSION_KEYS = [
  "view_analytics",
  "draft_campaigns",
  "schedule_posts",
  "upload_creatives",
  "adjust_budgets",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];
