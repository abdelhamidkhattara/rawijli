import { ApiError, api, apiUrl, patch, post, postForm, remove, setCsrfToken } from "@/lib/api";
import { hydrate, loadState, mutate, resetDb, snapshot, subscribe } from "./store";
import type {
  AnalyticsResult,
  AiCreditTransaction,
  AppState,
  Approval,
  AuditLogRecord,
  CalendarItem,
  Campaign,
  CampaignStatus,
  ChatMessage,
  Connection,
  Contract,
  CopilotCard,
  Creative,
  Deliverable,
  Dispute,
  FreelancerProfile,
  Grant,
  IntegrationStatus,
  Invitation,
  JobBrief,
  Notification,
  Paginated,
  PermissionKey,
  Platform,
  Proposal,
  Report,
  Role,
  SessionUser,
  Skill,
  Thread,
  TransactionRecord,
  User,
  Workspace,
  Subscription,
} from "@/shared/types/domain";

export { apiUrl, ApiError, resetDb, subscribe, snapshot };
export type { Approval, Paginated };

type QueryValue = string | number | boolean | null | undefined;

function qs(params: Record<string, QueryValue> = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export async function refreshState() {
  const state = await api<AppState>("/bootstrap");
  hydrate(state);
  return snapshot();
}

export const authService = {
  async restore(): Promise<User | null> {
    try {
      const me = await api<SessionUser>("/auth/me");
      setCsrfToken(me.csrfToken ?? null);
      await refreshState();
      return me;
    } catch {
      setCsrfToken(null);
      resetDb();
      return null;
    }
  },
  async login(email: string, password: string): Promise<User> {
    const user = await post<SessionUser>("/auth/login", { email, password });
    setCsrfToken(user.csrfToken ?? null);
    await refreshState();
    return user;
  },
  async register(input: {
    name: string;
    email: string;
    password: string;
    role: "owner" | "freelancer";
    company?: string;
    plan?: string;
    headline?: string;
  }): Promise<User> {
    const user = await post<SessionUser>("/auth/register", input);
    setCsrfToken(user.csrfToken ?? null);
    await refreshState();
    return user;
  },
  async logout(): Promise<void> {
    try {
      await post("/auth/logout");
    } catch {
      /* the cookie may already be invalid */
    }
    setCsrfToken(null);
    resetDb();
  },
};

function upsertWorkspace(workspaceId: string) {
  return snapshot().workspaces.find((w) => w.id === workspaceId) ?? null;
}

export function workspaceIdFor(user: User, override?: string) {
  if (user.role === "owner") return user.workspaceId ?? override ?? loadState().workspaces[0]?.id ?? "";
  if (override) return override;
  const grant = loadState().grants.find((g) => g.freelancerId === user.freelancerId && g.accessEnabled);
  return grant?.workspaceId ?? loadState().workspaces[0]?.id ?? "";
}

/* ------------------------------------------------------------------ */
/* Ads manager                                                         */
/* ------------------------------------------------------------------ */

export interface CampaignQuery {
  workspaceId: string;
  platform?: Platform | "all";
  status?: CampaignStatus | "all";
  objective?: string;
  connectionId?: string;
  q?: string;
  page?: number;
  perPage?: number;
}

export const adsService = {
  async overview(workspaceId: string) {
    const s = loadState();
    const campaigns = s.campaigns.filter((c) => c.workspaceId === workspaceId);
    const active = campaigns.filter((c) => c.status === "active");
    const spend = active.reduce((a, c) => a + c.spend, 0);
    const revenue = active.reduce((a, c) => a + c.revenue, 0);
    return {
      campaigns,
      adSets: s.adSets.filter((a) => campaigns.some((c) => c.id === a.campaignId)),
      ads: s.ads.filter((ad) => s.adSets.some((set) => set.id === ad.adSetId && campaigns.some((c) => c.id === set.campaignId))),
      series: s.series[workspaceId] ?? [],
      kpis: {
        spend,
        revenue,
        roas: spend ? revenue / spend : 0,
        conversions: active.reduce((a, c) => a + c.conversions, 0),
        ctr: active.length ? active.reduce((a, c) => a + c.ctr, 0) / active.length : 0,
        cpc: active.length ? active.reduce((a, c) => a + c.cpc, 0) / active.length : 0,
      },
    };
  },
  async list(query: CampaignQuery) {
    return api<Paginated<Campaign>>(
      `/campaigns${qs({
        workspaceId: query.workspaceId,
        platform: query.platform && query.platform !== "all" ? query.platform : undefined,
        status: query.status && query.status !== "all" ? query.status : undefined,
        objective: query.objective || undefined,
        connectionId: query.connectionId || undefined,
        q: query.q || undefined,
        page: query.page,
        perPage: query.perPage,
      })}`,
    );
  },
  async toggleCampaign(id: string) {
    const campaign = loadState().campaigns.find((x) => x.id === id);
    if (!campaign) throw new Error("Campaign not found");
    const status = campaign.status === "active" ? "paused" : "active";
    await post(`/campaigns/${id}/status`, { status });
    await refreshState();
  },
  async createDraft(input: {
    workspaceId: string;
    name: string;
    platform: Platform;
    objective: string;
    dailyBudget: number;
    asFreelancer?: boolean;
  }) {
    const workspace = upsertWorkspace(input.workspaceId);
    const connection = loadState().connections.find(
      (c) => c.workspaceId === input.workspaceId && c.platform === input.platform && c.status === "connected",
    );
    const campaign = await post<Campaign>("/campaigns", {
      workspaceId: input.workspaceId,
      connectionId: connection?.id ?? null,
      name: input.name,
      platform: input.platform,
      objective: input.objective,
      dailyBudget: input.dailyBudget,
      publish: !input.asFreelancer,
      adSets: [
        {
          name: `${workspace?.name ?? "Workspace"} · prospecting`,
          targeting: "Broad, lookalike 1%, interest stack",
          dailyBudget: input.dailyBudget,
          ads: [
            {
              name: `${input.name} · primary`,
              format: "image",
              headline: input.name,
              primaryText: `Draft creative for ${input.name}. Replace with an approved creative before publishing.`,
              destinationUrl: null,
            },
          ],
        },
      ],
    });
    await refreshState();
    return campaign;
  },
  async requestBudgetChange(campaignId: string, to: number, reason = "Requested from the workspace after reviewing performance.") {
    const result = await post<{ applied?: boolean }>(`/campaigns/${campaignId}/budget`, { dailyBudget: to, reason });
    await refreshState();
    return result;
  },
  async createAdSet(campaignId: string, input: { name: string; targeting?: string | null; dailyBudget?: number; status?: "draft" | "active" | "paused" }) {
    const row = await post(`/campaigns/${campaignId}/ad-sets`, input);
    await refreshState();
    return row;
  },
  async updateAdSet(id: string, input: { name?: string; targeting?: string | null; dailyBudget?: number; status?: "draft" | "active" | "paused" }) {
    const row = await patch(`/ad-sets/${id}`, input);
    await refreshState();
    return row;
  },
  async deleteAdSet(id: string) {
    await remove(`/ad-sets/${id}`);
    await refreshState();
  },
  async createAd(adSetId: string, input: { name: string; format?: "image" | "video" | "carousel" | "text"; headline?: string | null; primaryText?: string | null; destinationUrl?: string | null; status?: "draft" | "active" | "paused" }) {
    const row = await post(`/ad-sets/${adSetId}/ads`, input);
    await refreshState();
    return row;
  },
  async updateAd(id: string, input: { name?: string; format?: "image" | "video" | "carousel" | "text"; headline?: string | null; primaryText?: string | null; destinationUrl?: string | null; status?: "draft" | "active" | "paused" }) {
    const row = await patch(`/ads/${id}`, input);
    await refreshState();
    return row;
  },
  async deleteAd(id: string) {
    await remove(`/ads/${id}`);
    await refreshState();
  },
};

/* ------------------------------------------------------------------ */
/* Analytics + reports                                                 */
/* ------------------------------------------------------------------ */

export interface AnalyticsQuery {
  from?: string;
  to?: string;
  platform?: Platform | "all";
  status?: CampaignStatus | "all";
  objective?: string;
  connectionId?: string;
  q?: string;
}

function analyticsParams(params: AnalyticsQuery) {
  return {
    from: params.from,
    to: params.to,
    platform: params.platform && params.platform !== "all" ? params.platform : undefined,
    status: params.status && params.status !== "all" ? params.status : undefined,
    objective: params.objective || undefined,
    connectionId: params.connectionId || undefined,
    q: params.q || undefined,
  };
}

export const analyticsService = {
  async get(workspaceId: string, params: AnalyticsQuery = {}) {
    return api<AnalyticsResult>(`/workspaces/${workspaceId}/analytics${qs(analyticsParams(params))}`);
  },
  exportUrl(workspaceId: string, params: AnalyticsQuery = {}) {
    return apiUrl(`/workspaces/${workspaceId}/analytics/export${qs(analyticsParams(params))}`);
  },
  async createReport(
    workspaceId: string,
    dateFrom: string,
    dateTo: string,
    format: "csv" | "pdf",
    extra: { platform?: Platform; status?: CampaignStatus; objective?: string; connectionId?: string } = {},
  ) {
    const report = await post<Report>("/reports", { workspaceId, dateFrom, dateTo, format, ...extra });
    await refreshState();
    return report;
  },
  async listReports(workspaceId?: string) {
    return api<Report[]>(`/reports${qs({ workspaceId })}`);
  },
  downloadUrl(reportId: string) {
    return apiUrl(`/reports/${reportId}/download`);
  },
};

/* ------------------------------------------------------------------ */
/* Connections                                                         */
/* ------------------------------------------------------------------ */

type ConnectionKind = "page" | "profile" | "ad_account" | "tiktok_account";
interface SandboxAccount {
  externalId: string;
  name: string;
  platform: Platform;
  kind: ConnectionKind;
}

export const connectionService = {
  async list(workspaceId: string) {
    return loadState().connections.filter((c) => c.workspaceId === workspaceId);
  },
  async status() {
    return api<IntegrationStatus>("/connections/status");
  },
  oauthUrl(platform: "meta" | "tiktok", workspaceId: string, kind: ConnectionKind, opts?: { rerequest?: boolean }) {
    return apiUrl(
      `/connections/oauth/${platform}?workspaceId=${encodeURIComponent(workspaceId)}&kind=${encodeURIComponent(kind)}${opts?.rerequest ? "&rerequest=1" : ""}`,
    );
  },
  async accounts(kind: ConnectionKind) {
    return api<SandboxAccount[]>(`/connections/accounts${qs({ kind })}`);
  },
  async sync(id: string) {
    await post<Connection>(`/connections/${id}/action`, { action: "sync" });
    await refreshState();
  },
  async connect(workspaceId: string, kind: ConnectionKind, name?: string) {
    const accounts = await connectionService.accounts(kind);
    const account = accounts[0];
    if (!account?.externalId) throw new ApiError("No sandbox account is available for this connection type.", 422);
    const connection = await post<Connection>("/connections", {
      workspaceId,
      kind,
      externalId: account.externalId,
      name: name || account.name || "Sandbox account",
    });
    await refreshState();
    return connection;
  },
  async reconnect(id: string) {
    await post<Connection>(`/connections/${id}/action`, { action: "reconnect" });
    await refreshState();
  },
  async disconnect(id: string) {
    await post<Connection>(`/connections/${id}/action`, { action: "disconnect" });
    await refreshState();
  },
};

/* ------------------------------------------------------------------ */
/* Marketplace: freelancers, jobs, invitations                         */
/* ------------------------------------------------------------------ */

export type DirectorySort = "rating" | "reviews" | "rate_asc" | "rate_desc" | "newest";

export interface FreelancerQuery {
  skill?: Skill | "all";
  platform?: Platform | "all";
  q?: string;
  sort?: DirectorySort;
  page?: number;
  perPage?: number;
}

export interface JobQuery {
  workspaceId?: string;
  status?: JobBrief["status"] | "all";
  skill?: Skill | "all";
  platform?: Platform | "all";
  q?: string;
  page?: number;
  perPage?: number;
}

export interface JobDraft {
  title: string;
  description: string;
  skills: Skill[];
  platforms: Platform[];
  budget: number;
  durationDays: number;
  aiGenerated: boolean;
}

export interface HireInput {
  title?: string;
  amount?: number;
  milestones?: Array<{ title: string; amount: number; dueDate?: string | null }>;
}

export const marketplaceService = {
  async listFreelancers(query: FreelancerQuery = {}) {
    return api<Paginated<FreelancerProfile>>(
      `/marketplace/freelancers${qs({
        skill: query.skill && query.skill !== "all" ? query.skill : undefined,
        platform: query.platform && query.platform !== "all" ? query.platform : undefined,
        q: query.q || undefined,
        sort: query.sort,
        page: query.page,
        perPage: query.perPage,
      })}`,
    );
  },
  async fetchProfile(id: string) {
    return api<FreelancerProfile>(`/marketplace/freelancers/${id}`);
  },
  async directory(filters: { skill?: Skill | "all"; platform?: Platform | "all"; q?: string; sort?: DirectorySort } = {}) {
    return api<FreelancerProfile[]>(
      `/public/freelancers${qs({
        skill: filters.skill && filters.skill !== "all" ? filters.skill : undefined,
        platform: filters.platform && filters.platform !== "all" ? filters.platform : undefined,
        q: filters.q || undefined,
        sort: filters.sort,
      })}`,
    );
  },
  /** Reads the profile cached by the last bootstrap (approved profiles for owners). */
  profile(id: string) {
    return loadState().freelancers.find((f) => f.id === id) ?? null;
  },
  async listJobs(query: JobQuery = {}) {
    return api<Paginated<JobBrief>>(
      `/marketplace/jobs${qs({
        workspaceId: query.workspaceId,
        status: query.status && query.status !== "all" ? query.status : undefined,
        skill: query.skill && query.skill !== "all" ? query.skill : undefined,
        platform: query.platform && query.platform !== "all" ? query.platform : undefined,
        q: query.q || undefined,
        page: query.page,
        perPage: query.perPage,
      })}`,
    );
  },
  async postJob(input: {
    workspaceId: string;
    title: string;
    description?: string | null;
    skills: Skill[];
    platforms?: Platform[];
    budget: number;
    durationDays?: number;
    aiGenerated?: boolean;
  }) {
    const job = await post<JobBrief>("/marketplace/jobs", {
      workspaceId: input.workspaceId,
      title: input.title,
      description: input.description ?? null,
      skills: input.skills,
      platforms: input.platforms ?? [],
      budget: input.budget,
      durationDays: input.durationDays ?? 14,
      aiGenerated: input.aiGenerated ?? false,
    });
    await refreshState();
    return job;
  },
  async aiDraft(workspaceId: string) {
    return post<JobDraft>("/marketplace/jobs/ai-draft", { workspaceId });
  },
  async updateJob(
    id: string,
    input: {
      title?: string;
      description?: string | null;
      skills?: Skill[];
      platforms?: Platform[];
      budget?: number;
      durationDays?: number;
      status?: "open" | "reviewing" | "closed";
    },
  ) {
    const job = await patch<JobBrief>(`/marketplace/jobs/${id}`, input);
    await refreshState();
    return job;
  },
  async propose(jobId: string, cover: string, bid: number, days: number) {
    const proposal = await post<Proposal>(`/marketplace/jobs/${jobId}/propose`, { cover, bid, days });
    await refreshState();
    return proposal;
  },
  async hire(jobId: string, freelancerId: string, opts: HireInput = {}) {
    const job = loadState().jobs.find((j) => j.id === jobId);
    const workspaceId = job?.workspaceId;
    if (!workspaceId) throw new Error("Job missing");
    const amount = opts.amount ?? job.budget;
    const result = await post<{ contract: unknown; grant: unknown }>("/marketplace/hire", {
      workspaceId,
      jobId,
      freelancerId,
      ...(opts.title ? { title: opts.title } : {}),
      amount,
      ...(opts.milestones ? { milestones: opts.milestones } : {}),
    });
    await refreshState();
    return result;
  },
  proposalsFor(jobId: string) {
    return loadState().proposals.filter((p) => p.jobId === jobId);
  },
  invitationsFor(freelancerId: string) {
    return loadState().invitations.filter((i) => i.freelancerId === freelancerId);
  },
  async listInvitations(params: { workspaceId?: string; status?: Invitation["status"] | "all" } = {}) {
    return api<Invitation[]>(
      `/marketplace/invitations${qs({
        workspaceId: params.workspaceId,
        status: params.status && params.status !== "all" ? params.status : undefined,
      })}`,
    );
  },
  async createInvitation(workspaceId: string, freelancerId: string, reason?: string, jobId?: string) {
    const invitation = await post<Invitation>("/marketplace/invitations", {
      workspaceId,
      freelancerId,
      ...(reason ? { reason } : {}),
      ...(jobId ? { jobId } : {}),
    });
    await refreshState();
    return invitation;
  },
  async respondInvite(id: string, accept: boolean) {
    const invitation = await patch<Invitation>(`/marketplace/invitations/${id}`, { accept });
    await refreshState();
    return invitation;
  },
  async deleteInvitation(id: string) {
    await remove(`/marketplace/invitations/${id}`);
    await refreshState();
  },
  async reviewProposal(id: string, status: "shortlisted" | "declined" | "withdrawn") {
    const proposal = await patch<Proposal>(`/marketplace/proposals/${id}`, { status });
    await refreshState();
    return proposal;
  },
  async listProposals(params: { jobId?: string; status?: string; q?: string; page?: number; perPage?: number } = {}) {
    return api<Paginated<Proposal>>(
      `/proposals${qs({
        jobId: params.jobId,
        status: params.status && params.status !== "all" ? params.status : undefined,
        q: params.q || undefined,
        page: params.page,
        perPage: params.perPage,
      })}`,
    );
  },
  async listJobProposals(jobId: string) {
    return api<Proposal[]>(`/marketplace/jobs/${jobId}/proposals`);
  },
};

/* ------------------------------------------------------------------ */
/* Workspace access (grants)                                           */
/* ------------------------------------------------------------------ */

export const accessService = {
  grants(workspaceId: string) {
    return loadState().grants.filter((g) => g.workspaceId === workspaceId);
  },
  grantFor(workspaceId: string, freelancerId: string) {
    return loadState().grants.find((g) => g.workspaceId === workspaceId && g.freelancerId === freelancerId) ?? null;
  },
  async setAccess(grantId: string, enabled: boolean) {
    await patch<Grant>(`/grants/${grantId}`, { accessEnabled: enabled });
    await refreshState();
  },
  async setPermission(grantId: string, key: PermissionKey, value: boolean) {
    await patch<Grant>(`/grants/${grantId}`, { permission: key, value });
    await refreshState();
  },
  async createGrant(workspaceId: string, freelancerId: string, permissions?: Partial<Record<PermissionKey, boolean>>) {
    const grant = await post<Grant>(`/workspaces/${workspaceId}/grants`, {
      freelancerId,
      ...(permissions ? { permissions } : {}),
    });
    await refreshState();
    return grant;
  },
  async deleteGrant(grantId: string) {
    await remove(`/grants/${grantId}`);
    await refreshState();
  },
  can(grant: Grant | null, key: PermissionKey) {
    return !!grant?.accessEnabled && !!grant.permissions[key];
  },
};

/* ------------------------------------------------------------------ */
/* Approvals + deliverables                                            */
/* ------------------------------------------------------------------ */

export interface ApprovalQuery {
  workspaceId?: string;
  status?: Approval["status"] | "all";
  type?: Approval["type"] | "all";
  q?: string;
  page?: number;
  perPage?: number;
}

export const approvalService = {
  list(workspaceId: string) {
    return loadState().approvals.filter((a) => a.workspaceId === workspaceId);
  },
  async listPaged(query: ApprovalQuery = {}) {
    return api<Paginated<Approval>>(
      `/approvals${qs({
        workspaceId: query.workspaceId,
        status: query.status && query.status !== "all" ? query.status : undefined,
        type: query.type && query.type !== "all" ? query.type : undefined,
        q: query.q || undefined,
        page: query.page,
        perPage: query.perPage,
      })}`,
    );
  },
  async decide(id: string, status: "approved" | "rejected") {
    await patch(`/approvals/${id}`, { decision: status });
    await refreshState();
  },
};

export interface DeliverableQuery {
  workspaceId?: string;
  status?: Deliverable["status"] | "all";
  q?: string;
  page?: number;
  perPage?: number;
}

export const deliverableService = {
  list(opts: { workspaceId?: string; freelancerId?: string }) {
    return loadState().deliverables.filter((d) => {
      if (opts.workspaceId && d.workspaceId !== opts.workspaceId) return false;
      if (opts.freelancerId && d.freelancerId !== opts.freelancerId) return false;
      return true;
    });
  },
  async query(params: DeliverableQuery = {}) {
    return api<Paginated<Deliverable>>(
      `/deliverables${qs({
        workspaceId: params.workspaceId,
        status: params.status && params.status !== "all" ? params.status : undefined,
        q: params.q || undefined,
        page: params.page,
        perPage: params.perPage,
      })}`,
    );
  },
  async submit(contractId: string, title: string, notes: string, file?: File, link?: string) {
    const row = file
      ? await this.upload("/deliverables", { contractId, title, notes, link, file })
      : await post<Deliverable>("/deliverables", { contractId, title, notes, link: link || undefined });
    await refreshState();
    return row;
  },
  async resubmit(id: string, input: { title?: string; notes?: string; link?: string; file?: File }) {
    if (input.file) {
      const fd = new FormData();
      if (input.title) fd.append("title", input.title);
      if (input.notes !== undefined) fd.append("notes", input.notes);
      if (input.link !== undefined) fd.append("link", input.link);
      fd.append("file", input.file);
      await postForm(`/deliverables/${id}/revisions`, fd);
    } else {
      await post(`/deliverables/${id}/revisions`, {
        ...(input.title ? { title: input.title } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.link !== undefined ? { link: input.link } : {}),
      });
    }
    await refreshState();
  },
  async review(id: string, decision: "approved" | "revision", comment?: string) {
    await post(`/deliverables/${id}/review`, { decision, comment: comment || undefined });
    await refreshState();
  },
  async comment(id: string, body: string) {
    await post(`/deliverables/${id}/comments`, { body });
    await refreshState();
  },
  async upload(path: string, input: { contractId?: string; title?: string; notes?: string; link?: string; file: File }) {
    const fd = new FormData();
    if (input.contractId) fd.append("contractId", input.contractId);
    if (input.title) fd.append("title", input.title);
    if (input.notes !== undefined) fd.append("notes", input.notes);
    if (input.link !== undefined) fd.append("link", input.link);
    fd.append("file", input.file);
    return postForm<Deliverable>(path, fd);
  },
};

/* ------------------------------------------------------------------ */
/* Calendar + creatives                                                */
/* ------------------------------------------------------------------ */

export interface CalendarQuery {
  workspaceId: string;
  from?: string;
  to?: string;
  channel?: CalendarItem["channel"] | "all";
  kind?: CalendarItem["kind"] | "all";
  status?: CalendarItem["status"] | "all";
  q?: string;
  page?: number;
  perPage?: number;
}

export interface CreativeQuery {
  workspaceId: string;
  platform?: Creative["platform"] | "all";
  kind?: "generated" | "upload" | "all";
  q?: string;
  page?: number;
  perPage?: number;
}

export const calendarService = {
  list(workspaceId: string) {
    return loadState().calendar.filter((c) => c.workspaceId === workspaceId);
  },
  creatives(workspaceId: string) {
    return loadState().creatives.filter((c) => c.workspaceId === workspaceId);
  },
  async query(params: CalendarQuery) {
    return api<Paginated<CalendarItem>>(
      `/calendar${qs({
        workspaceId: params.workspaceId,
        from: params.from,
        to: params.to,
        channel: params.channel && params.channel !== "all" ? params.channel : undefined,
        kind: params.kind && params.kind !== "all" ? params.kind : undefined,
        status: params.status && params.status !== "all" ? params.status : undefined,
        q: params.q || undefined,
        page: params.page,
        perPage: params.perPage,
      })}`,
    );
  },
  async addItem(item: Omit<CalendarItem, "id" | "createdBy"> & { createdBy?: string | null }) {
    const row = await post<CalendarItem>("/calendar", {
      workspaceId: item.workspaceId,
      date: item.date,
      time: item.time,
      channel: item.channel,
      kind: item.kind,
      title: item.title,
      caption: item.caption,
      status: item.status === "scheduled" ? "scheduled" : "draft",
    });
    await refreshState();
    return row;
  },
  async updateItem(
    id: string,
    input: Partial<Pick<CalendarItem, "date" | "time" | "channel" | "kind" | "title" | "caption" | "status">>,
  ) {
    const body: Record<string, unknown> = {};
    if (input.date !== undefined) body.date = input.date;
    if (input.time !== undefined) body.time = input.time;
    if (input.channel !== undefined) body.channel = input.channel;
    if (input.kind !== undefined) body.kind = input.kind;
    if (input.title !== undefined) body.title = input.title;
    if (input.caption !== undefined) body.caption = input.caption;
    if (input.status !== undefined && input.status !== "pending_approval") body.status = input.status;
    const row = await patch<CalendarItem>(`/calendar/${id}`, body);
    await refreshState();
    return row;
  },
  async deleteItem(id: string) {
    await remove(`/calendar/${id}`);
    await refreshState();
  },
  async addCreative(c: Omit<Creative, "id" | "createdAt">) {
    const row = await post<Creative>("/creatives", {
      workspaceId: c.workspaceId,
      title: c.title,
      caption: c.caption,
      headline: c.headline,
      platform: c.platform,
      hue: c.hue,
      kind: "generated",
    });
    await refreshState();
    return row;
  },
  async listCreatives(params: CreativeQuery) {
    return api<Paginated<Creative>>(
      `/creatives${qs({
        workspaceId: params.workspaceId,
        platform: params.platform && params.platform !== "all" ? params.platform : undefined,
        kind: params.kind && params.kind !== "all" ? params.kind : undefined,
        q: params.q || undefined,
        page: params.page,
        perPage: params.perPage,
      })}`,
    );
  },
  async uploadCreative(input: {
    workspaceId: string;
    title: string;
    caption?: string | null;
    headline?: string | null;
    platform: Creative["platform"];
    hue?: number;
    file: File;
  }) {
    const fd = new FormData();
    fd.append("workspaceId", input.workspaceId);
    fd.append("title", input.title);
    if (input.caption) fd.append("caption", input.caption);
    if (input.headline) fd.append("headline", input.headline);
    fd.append("platform", input.platform);
    if (input.hue !== undefined) fd.append("hue", String(input.hue));
    fd.append("file", input.file);
    const row = await postForm<Creative>("/creatives", fd);
    await refreshState();
    return row;
  },
  async deleteCreative(id: string) {
    await remove(`/creatives/${id}`);
    await refreshState();
  },
  async schedulePost(input: {
    workspaceId: string;
    date: string;
    time: string;
    channel: CalendarItem["channel"];
    kind: CalendarItem["kind"];
    title: string;
    caption: string;
    status?: CalendarItem["status"];
    asFreelancer?: boolean;
  }) {
    const row = await post<CalendarItem>("/calendar", {
      workspaceId: input.workspaceId,
      date: input.date,
      time: input.time,
      channel: input.channel,
      kind: input.kind,
      title: input.title,
      caption: input.caption,
      status: input.status === "draft" ? "draft" : "scheduled",
    });
    await refreshState();
    return row;
  },
};

/* ------------------------------------------------------------------ */
/* Copilot                                                             */
/* ------------------------------------------------------------------ */

export interface CopilotAnswer {
  userMsg: ChatMessage;
  botMsg: ChatMessage;
  createdCreative?: boolean;
  creativeId?: string | null;
  provider?: string;
}

export interface CopilotConversation {
  id: string;
  workspaceId: string;
  userId: string;
  title: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CopilotConversationsList {
  conversations: CopilotConversation[];
  legacyCount: number;
  provider: "sandbox" | "deepseek";
}

export const copilotService = {
  history(workspaceId: string) {
    return loadState().chats.filter((c) => c.workspaceId === workspaceId);
  },
  async fetchHistory(workspaceId: string, legacyOnly = false) {
    return api<ChatMessage[]>(`/copilot/messages${qs({ workspaceId, ...(legacyOnly ? { legacyOnly: "1" } : {}) })}`);
  },
  async ask(workspaceId: string, content: string, conversationId?: string | null) {
    const result = await post<CopilotAnswer>("/copilot/ask", {
      workspaceId,
      content,
      ...(conversationId ? { conversationId } : {}),
    });
    await refreshState();
    return result;
  },
  listConversations(workspaceId: string) {
    return api<CopilotConversationsList>(`/copilot/conversations${qs({ workspaceId })}`);
  },
  fetchConversation(id: string) {
    return api<{ conversation: CopilotConversation; messages: ChatMessage[] }>(
      `/copilot/conversations/${encodeURIComponent(id)}`,
    );
  },
  createConversation(workspaceId: string, title?: string) {
    return post<CopilotConversation>("/copilot/conversations", { workspaceId, ...(title ? { title } : {}) });
  },
  renameConversation(id: string, title: string) {
    return patch<CopilotConversation>(`/copilot/conversations/${encodeURIComponent(id)}`, { title });
  },
  deleteConversation(id: string) {
    return remove<{ deleted: boolean; id: string }>(`/copilot/conversations/${encodeURIComponent(id)}`);
  },
};

/* ------------------------------------------------------------------ */
/* Messaging + notifications                                           */
/* ------------------------------------------------------------------ */

export const messageService = {
  threadsFor(userId: string) {
    return loadState().threads.filter((t) => t.participants.includes(userId));
  },
  async listThreads() {
    return api<Thread[]>("/threads");
  },
  messages(threadId: string) {
    return loadState().messages.filter((m) => m.threadId === threadId);
  },
  async fetchMessages(threadId: string) {
    return api<NonNullable<AppState["messages"]>>(`/threads/${threadId}/messages`);
  },
  async markThreadRead(threadId: string) {
    return post<{ read: boolean }>(`/threads/${threadId}/read`);
  },
  async send(threadId: string, body: string) {
    await post(`/threads/${threadId}/messages`, { body });
    await refreshState();
  },
  async sendWithFile(threadId: string, body: string, file: File) {
    const fd = new FormData();
    if (body) fd.append("body", body);
    fd.append("file", file);
    await postForm(`/threads/${threadId}/messages`, fd);
    await refreshState();
  },
  async createThread(participantId: string, workspaceId?: string | null, body?: string) {
    const result = await post<{ thread: Thread; created: boolean }>("/threads", {
      participantId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(body ? { body } : {}),
    });
    await refreshState();
    return result;
  },
};

export interface NotificationPage {
  items: Notification[];
  meta: { page: number; perPage: number; total: number; totalPages: number };
  unreadCount: number;
}

export const notifyService = {
  mine(userId: string) {
    return loadState().notifications.filter((n) => n.userId === userId);
  },
  async list(params: { unread?: boolean; page?: number; perPage?: number } = {}) {
    return api<NotificationPage>(`/notifications${qs({ unread: params.unread, page: params.page, perPage: params.perPage })}`);
  },
  async markRead(id: string) {
    mutate((s) => {
      const n = s.notifications.find((x) => x.id === id);
      if (n) n.read = true;
    });
    try {
      await post(`/notifications/${id}/read`);
    } catch {
      /* optimistic update is reconciled on the next bootstrap refresh */
    }
  },
  async markAllRead() {
    mutate((s) => {
      s.notifications.forEach((n) => {
        n.read = true;
      });
    });
    try {
      await post("/notifications/read-all");
    } catch {
      /* optimistic update is reconciled on the next bootstrap refresh */
    }
  },
};

/* ------------------------------------------------------------------ */
/* Contracts, workspaces, account, public directory                    */
/* ------------------------------------------------------------------ */

export interface ContractQuery {
  workspaceId?: string;
  status?: Contract["status"] | "all";
  q?: string;
  page?: number;
  perPage?: number;
}

export interface TransactionQuery {
  contractId?: string;
  workspaceId?: string;
  type?: string;
  status?: string;
  page?: number;
  perPage?: number;
}

export type MilestonePlanInput = Array<{ title: string; amount: number; dueDate?: string | null }>;

export const contractService = {
  async milestone(id: string, action: "submit" | "approve" | "pay") {
    await patch(`/marketplace/milestones/${id}`, { action });
    await refreshState();
  },
  async openDispute(contractId: string, reason: string) {
    await post<Dispute>(`/contracts/${contractId}/disputes`, { reason });
    await refreshState();
  },
  async list(query: ContractQuery = {}) {
    return api<Paginated<Contract>>(
      `/contracts${qs({
        workspaceId: query.workspaceId,
        status: query.status && query.status !== "all" ? query.status : undefined,
        q: query.q || undefined,
        page: query.page,
        perPage: query.perPage,
      })}`,
    );
  },
  async fetch(id: string) {
    return api<Contract>(`/contracts/${id}`);
  },
  async create(input: { workspaceId: string; freelancerId: string; title: string; amount: number; terms?: string | null; milestones: MilestonePlanInput }) {
    const result = await post<{ contract: Contract; grant: Grant }>("/contracts", input);
    await refreshState();
    return result;
  },
  async replaceMilestones(contractId: string, milestones: MilestonePlanInput) {
    const updated = await post<Contract>(`/contracts/${contractId}/milestones`, { milestones });
    await refreshState();
    return updated;
  },
  async transactions(query: TransactionQuery = {}) {
    return api<Paginated<TransactionRecord>>(
      `/transactions${qs({
        contractId: query.contractId,
        workspaceId: query.workspaceId,
        type: query.type && query.type !== "all" ? query.type : undefined,
        status: query.status && query.status !== "all" ? query.status : undefined,
        page: query.page,
        perPage: query.perPage,
      })}`,
    );
  },
};

export interface ProfilePatchInput {
  name?: string;
  headline?: string;
  bio?: string;
  hourlyRate?: number;
  location?: string;
  availability?: string;
  publicVisible?: boolean;
  skills?: Skill[];
  platforms?: Platform[];
}

export const profileService = {
  async get() {
    return api<FreelancerProfile>("/profile");
  },
  async update(patchBody: ProfilePatchInput) {
    const profile = await patch<FreelancerProfile>("/profile", patchBody);
    await refreshState();
    return profile;
  },
  async saveFreelancer(_id: string, patchBody: ProfilePatchInput) {
    return this.update(patchBody);
  },
  async uploadAvatar(file: File) {
    const fd = new FormData();
    fd.append("avatar", file);
    const profile = await postForm<FreelancerProfile>("/profile/avatar", fd);
    await refreshState();
    return profile;
  },
  async submitVetting(note?: string) {
    const profile = await post<FreelancerProfile>("/profile/vetting", note ? { note } : {});
    await refreshState();
    return profile;
  },
  async addPackage(_id: string, pkg: { name: string; price: number; detail: string }) {
    const created = await post<{ id: string }>("/profile/packages", pkg);
    await refreshState();
    return created;
  },
  async removePackage(profileId: string, packageIdOrName: string) {
    let pkgId = packageIdOrName;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(packageIdOrName)) {
      const profile = loadState().freelancers.find((f) => f.id === profileId);
      const pkg = profile?.packages.find((p) => p.name === packageIdOrName);
      if (!pkg?.id) throw new Error("Package not found");
      pkgId = pkg.id;
    }
    await remove(`/profile/packages/${pkgId}`);
    await refreshState();
  },
  async addPortfolio(
    _id: string,
    item: { title: string; caption?: string; kind: "image" | "video"; hue: number; file?: File },
  ) {
    let created: { id: string };
    if (item.file) {
      const fd = new FormData();
      fd.append("title", item.title);
      if (item.caption) fd.append("caption", item.caption);
      fd.append("kind", item.kind);
      fd.append("hue", String(item.hue));
      fd.append("file", item.file);
      created = await postForm<{ id: string }>("/profile/portfolio", fd);
    } else {
      created = await post<{ id: string }>("/profile/portfolio", {
        title: item.title,
        caption: item.caption ?? "",
        kind: item.kind,
        hue: item.hue,
      });
    }
    await refreshState();
    return created;
  },
  async updatePortfolio(portfolioId: string, input: { title: string; caption?: string; kind?: "image" | "video"; hue?: number }) {
    const updated = await patch<{ id: string }>(`/profile/portfolio/${portfolioId}`, input);
    await refreshState();
    return updated;
  },
  async removePortfolio(_id: string, portfolioId: string) {
    await remove(`/profile/portfolio/${portfolioId}`);
    await refreshState();
  },
};

export interface AuditLogQuery {
  action?: string;
  entityType?: string;
  q?: string;
  page?: number;
  perPage?: number;
}

export const adminService = {
  snapshot() {
    const s = loadState();
    return {
      users: s.users,
      workspaces: s.workspaces,
      freelancers: s.freelancers,
      contracts: s.contracts,
      disputes: s.disputes,
      jobs: s.jobs,
      grants: s.grants,
      gmv: s.contracts.reduce((a, c) => a + c.amount, 0),
      aiUsed: s.users.reduce((a, u) => a + ((u as { aiCreditsUsed?: number }).aiCreditsUsed ?? 0), 0),
    };
  },
  async setUserStatus(id: string, status: User["status"]) {
    await patch(`/admin/users/${id}`, { status });
    await refreshState();
  },
  async updateUser(
    id: string,
    patchBody: Partial<{ status: User["status"]; plan: "starter" | "growth" | "scale"; aiCreditsLimit: number; aiCreditsUsed: number }>,
  ) {
    const cleaned = Object.fromEntries(Object.entries(patchBody).filter(([, v]) => v !== undefined));
    await patch(`/admin/users/${id}`, cleaned);
    await refreshState();
  },
  async vet(freelancerId: string, vetting: "approved" | "rejected", reason?: string) {
    const profile = await post<FreelancerProfile>(`/admin/freelancers/${freelancerId}/vetting`, {
      decision: vetting,
      ...(reason ? { reason } : {}),
    });
    await refreshState();
    return profile;
  },
  async resolveDispute(id: string, input?: { resolution?: string; escrow?: "none" | "release" | "refund"; decision?: "resolved" | "escalated" }) {
    const dispute = await post<Dispute>(`/admin/disputes/${id}/resolve`, input ?? {});
    await refreshState();
    return dispute;
  },
  async auditLogs(query: AuditLogQuery = {}) {
    return api<Paginated<AuditLogRecord>>(
      `/admin/audit-logs${qs({
        action: query.action || undefined,
        entityType: query.entityType || undefined,
        q: query.q || undefined,
        page: query.page,
        perPage: query.perPage,
      })}`,
    );
  },
  async transactions(query: TransactionQuery = {}) {
    return contractService.transactions(query);
  },
  async listFreelancers(params: { vetting?: string; q?: string; page?: number; perPage?: number } = {}) {
    return api<Paginated<FreelancerProfile>>(
      `/admin/freelancers${qs({
        vetting: params.vetting && params.vetting !== "all" ? params.vetting : undefined,
        q: params.q || undefined,
        page: params.page,
        perPage: params.perPage,
      })}`,
    );
  },
  async listSubscriptions(params: { plan?: string; status?: string; workspaceId?: string; q?: string; page?: number; perPage?: number } = {}) {
    return api<Paginated<Subscription>>(
      `/admin/subscriptions${qs({
        plan: params.plan && params.plan !== "all" ? params.plan : undefined,
        status: params.status && params.status !== "all" ? params.status : undefined,
        workspaceId: params.workspaceId || undefined,
        q: params.q || undefined,
        page: params.page,
        perPage: params.perPage,
      })}`,
    );
  },
  async updateSubscription(id: string, input: Partial<{ plan: "starter" | "growth" | "scale"; status: "trialing" | "active" | "cancelled"; amount: number; currentPeriodEndsAt: string | null }>) {
    const updated = await patch<Subscription>(`/admin/subscriptions/${id}`, input);
    await refreshState();
    return updated;
  },
  async cancelSubscription(id: string) {
    const updated = await post<Subscription>(`/admin/subscriptions/${id}/cancel`, {});
    await refreshState();
    return updated;
  },
  async expireTrials() {
    return post<{ skipped: boolean; expired: number }>("/admin/subscriptions/expire-trials", {});
  },
  async listDisputes(params: { status?: string; workspaceId?: string; contractId?: string; q?: string; page?: number; perPage?: number } = {}) {
    return api<Paginated<DisputeWithContext>>(
      `/disputes${qs({
        status: params.status && params.status !== "all" ? params.status : undefined,
        workspaceId: params.workspaceId || undefined,
        contractId: params.contractId || undefined,
        q: params.q || undefined,
        page: params.page,
        perPage: params.perPage,
      })}`,
    );
  },
};

export interface DisputeWithContext extends Dispute {
  workspaceId?: string;
  contractTitle?: string;
}

export interface PaymentStatusInfo {
  provider: string;
  configured: boolean;
  isSandbox: boolean;
  mode: "sandbox" | "unconfigured-live";
  livePaymentsActive: boolean;
  realEscrowActive: boolean;
  label: string;
}

export const subscriptionService = {
  async listOwned() {
    return api<Subscription[]>("/subscriptions");
  },
  async paymentStatus() {
    return api<PaymentStatusInfo>("/payments/status");
  },
  async checkout(workspaceId: string, plan: "starter" | "growth" | "scale") {
    const result = await post<{ subscription: Subscription; billing: PaymentStatusInfo }>("/subscriptions/checkout", {
      workspaceId,
      plan,
    });
    await refreshState();
    return result;
  },
};

export interface WorkspaceBundle {
  workspace: Workspace;
  subscription: Subscription | null;
}

export const workspaceService = {
  async get(workspaceId: string) {
    return api<WorkspaceBundle>(`/workspaces/${workspaceId}`);
  },
  async update(
    workspaceId: string,
    input: { name?: string; industry?: string | null; timezone?: string | null; currency?: string },
  ) {
    const workspace = await patch<Workspace>(`/workspaces/${workspaceId}`, input);
    await refreshState();
    return workspace;
  },
  async updateAccount(input: { name?: string; title?: string | null; company?: string | null; avatar?: string | null }) {
    const user = await patch<User>("/account", input);
    await refreshState();
    return user;
  },
  async listGrants(workspaceId: string, q?: string) {
    return api<Grant[]>(`/workspaces/${workspaceId}/grants${qs({ q })}`);
  },
};

export function contractsFor(opts: { workspaceId?: string; freelancerId?: string }) {
  return loadState().contracts.filter((c) => {
    if (opts.workspaceId && c.workspaceId !== opts.workspaceId) return false;
    if (opts.freelancerId && c.freelancerId !== opts.freelancerId) return false;
    return true;
  });
}

export function clientWorkspaces(freelancerId: string) {
  const s = loadState();
  const ids = s.grants.filter((g) => g.freelancerId === freelancerId && g.accessEnabled).map((g) => g.workspaceId);
  return s.workspaces.filter((w) => ids.includes(w.id));
}

export const publicService = {
  async directory(filters: { skill?: Skill | "all"; platform?: Platform | "all"; q?: string; sort?: DirectorySort } = {}) {
    return api<FreelancerProfile[]>(
      `/public/freelancers${qs({
        skill: filters.skill && filters.skill !== "all" ? filters.skill : undefined,
        platform: filters.platform && filters.platform !== "all" ? filters.platform : undefined,
        q: filters.q || undefined,
        sort: filters.sort,
      })}`,
    );
  },
  async profile(id: string) {
    return api<FreelancerProfile>(`/public/freelancers/${id}`);
  },
};

export interface AiCreditOverview {
  user: { id: string; used: number; limit: number; remaining: number } | null;
  items: AiCreditTransaction[];
  meta: { page: number; perPage: number; total: number; totalPages: number };
}

export const aiCreditService = {
  async get(params: { userId?: string; type?: string; page?: number; perPage?: number } = {}) {
    return api<AiCreditOverview>(
      `/ai/credits${qs({ userId: params.userId, type: params.type, page: params.page, perPage: params.perPage })}`,
    );
  },
  async resetMonthly() {
    const result = await post<{ reset: number }>("/admin/ai/credits/reset-monthly");
    await refreshState();
    return result;
  },
};

export type { CopilotCard, Role, Skill };
