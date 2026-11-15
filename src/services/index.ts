import { addDays, format } from "date-fns";
import { ApiError, api, apiUrl, patch, post, postForm, remove } from "@/lib/api";
import { hydrate, loadState, mutate, resetDb, snapshot, subscribe } from "./store";
import type {
  AnalyticsResult,
  Approval,
  CalendarItem,
  Campaign,
  ChatMessage,
  CopilotCard,
  Creative,
  Deliverable,
  FreelancerProfile,
  Grant,
  IntegrationStatus,
  JobBrief,
  PermissionKey,
  Platform,
  Proposal,
  Report,
  Role,
  Skill,
  User,
} from "@/types";

export { resetDb, subscribe, snapshot };

let session: User | null = null;

export function currentUser(): User | null {
  return session;
}

export async function refreshState() {
  const state = await api<Record<string, unknown>>("/bootstrap");
  hydrate(state as never);
  return snapshot();
}

export const authService = {
  async restore() {
    try {
      session = await api<User>("/auth/me");
      await refreshState();
    } catch {
      session = null;
      resetDb();
    }
    return session;
  },
  async login(email: string, password: string) {
    session = await post<User>("/auth/login", { email, password });
    await refreshState();
    return session;
  },
  async register(input: { name: string; email: string; password: string; role: Role; company?: string; plan?: string; headline?: string }) {
    session = await post<User>("/auth/register", input);
    await refreshState();
    return session;
  },
  async logout() {
    try {
      await post("/auth/logout");
    } catch {
      /* the cookie may already be invalid */
    }
    session = null;
    resetDb();
  },
  me: currentUser,
};

function requireUser() {
  const u = currentUser();
  if (!u) throw new Error("Not authenticated");
  return u;
}

function upsertWorkspace(workspaceId: string) {
  return snapshot().workspaces.find((w) => w.id === workspaceId) ?? null;
}

export function workspaceIdFor(user: User, override?: string) {
  if (user.role === "owner") return user.workspaceId!;
  if (override) return override;
  const grant = loadState().grants.find((g) => g.freelancerId === user.freelancerId && g.accessEnabled);
  return grant?.workspaceId ?? loadState().workspaces[0]?.id ?? "";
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
  async requestBudgetChange(workspaceId: string, campaignId: string, to: number) {
    await post(`/campaigns/${campaignId}/budget`, { dailyBudget: to, reason: "Requested from the freelancer desk after reviewing performance." });
    await refreshState();
  },
};

export const analyticsService = {
  async get(workspaceId: string, params: { from?: string; to?: string; platform?: string; status?: string; objective?: string; connectionId?: string; q?: string } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return api<AnalyticsResult>(`/workspaces/${workspaceId}/analytics?${qs.toString()}`);
  },
  exportUrl(workspaceId: string, params: { from?: string; to?: string; platform?: string; status?: string; objective?: string; connectionId?: string; q?: string } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
    return apiUrl(`/workspaces/${workspaceId}/analytics/export?${qs.toString()}`);
  },
  async createReport(workspaceId: string, dateFrom: string, dateTo: string, format: "csv" | "pdf") {
    return post<Report>("/reports", { workspaceId, dateFrom, dateTo, format });
  },
  async listReports() {
    return api<Report[]>("/reports");
  },
  downloadUrl(reportId: string) {
    return apiUrl(`/reports/${reportId}/download`);
  },
};

export const connectionService = {
  async list(workspaceId: string) {
    return loadState().connections.filter((c) => c.workspaceId === workspaceId);
  },
  async status() {
    return api<IntegrationStatus>("/connections/status");
  },
  oauthUrl(platform: "meta" | "tiktok", workspaceId: string, kind: "page" | "profile" | "ad_account" | "tiktok_account") {
    return apiUrl(`/connections/oauth/${platform}?workspaceId=${encodeURIComponent(workspaceId)}&kind=${encodeURIComponent(kind)}`);
  },
  async sync(id: string) {
    await post(`/connections/${id}/action`, { action: "sync" });
    await refreshState();
  },
  async connect(workspaceId: string, kind: "page" | "profile" | "ad_account" | "tiktok_account", name: string) {
    const accounts = await api<Array<{ externalId?: string; external_id?: string; name?: string; id?: string }>>(
      `/connections/accounts?kind=${encodeURIComponent(kind)}`,
    );
    const account = accounts[0];
    const externalId = account?.externalId ?? account?.external_id ?? account?.id;
    if (!externalId) throw new ApiError("No sandbox account is available for this connection type.", 422);
    await post("/connections", {
      workspaceId,
      kind,
      externalId,
      name: name || account?.name || "Sandbox account",
    });
    await refreshState();
  },
  async reconnect(id: string) {
    await post(`/connections/${id}/action`, { action: "reconnect" });
    await refreshState();
  },
  async disconnect(id: string) {
    await post(`/connections/${id}/action`, { action: "disconnect" });
    await refreshState();
  },
};

export const marketplaceService = {
  async directory(filters?: { skill?: Skill | "all"; platform?: Platform | "all"; q?: string }) {
    return loadState()
      .freelancers.filter((f) => f.vetting === "approved")
      .filter((f) => !filters?.skill || filters.skill === "all" || f.skills.includes(filters.skill))
      .filter((f) => !filters?.platform || filters.platform === "all" || f.platforms.includes(filters.platform))
      .filter((f) => {
        const q = filters?.q?.toLowerCase() ?? "";
        if (!q) return true;
        return `${f.name} ${f.headline} ${f.bio}`.toLowerCase().includes(q);
      })
      .sort((a, b) => b.rating - a.rating);
  },
  profile(id: string) {
    return loadState().freelancers.find((f) => f.id === id) ?? null;
  },
  async jobs(opts?: { workspaceId?: string; status?: string }) {
    return loadState().jobs.filter((j) => {
      if (opts?.workspaceId && j.workspaceId !== opts.workspaceId) return false;
      if (opts?.status && j.status !== opts.status) return false;
      return true;
    });
  },
  async postJob(input: Omit<JobBrief, "id" | "createdAt" | "status" | "ownerId"> & { durationDays?: number; platforms?: Platform[] }) {
    const job = await post<JobBrief>("/marketplace/jobs", {
      workspaceId: input.workspaceId,
      title: input.title,
      description: input.description,
      skills: input.skills,
      platforms: input.platforms ?? [],
      budget: input.budget,
      durationDays: input.durationDays ?? 14,
      aiGenerated: input.aiGenerated ?? false,
    });
    await refreshState();
    return job;
  },
  async propose(jobId: string, cover: string, bid: number, days: number) {
    const proposal = await post<Proposal>(`/marketplace/jobs/${jobId}/propose`, { cover, bid, days });
    await refreshState();
    return proposal;
  },
  async hire(jobId: string, freelancerId: string) {
    const job = loadState().jobs.find((j) => j.id === jobId);
    if (!job) throw new Error("Job missing");
    const amount = job.budget;
    await post("/marketplace/hire", {
      workspaceId: job.workspaceId,
      jobId,
      freelancerId,
      title: job.title,
      amount,
      milestones: [
        { title: "Kickoff", amount: Math.round(amount * 0.3) },
        { title: "Delivery", amount: Math.round(amount * 0.7) },
      ],
    });
    await refreshState();
  },
  proposalsFor(jobId: string) {
    return loadState().proposals.filter((p) => p.jobId === jobId);
  },
  invitationsFor(freelancerId: string) {
    return loadState().invitations.filter((i) => i.freelancerId === freelancerId);
  },
  async respondInvite(id: string, accept: boolean) {
    await patch(`/marketplace/invitations/${id}`, { accept });
    await refreshState();
  },
};

export const accessService = {
  grants(workspaceId: string) {
    return loadState().grants.filter((g) => g.workspaceId === workspaceId);
  },
  grantFor(workspaceId: string, freelancerId: string) {
    return loadState().grants.find((g) => g.workspaceId === workspaceId && g.freelancerId === freelancerId) ?? null;
  },
  async setAccess(grantId: string, enabled: boolean) {
    await patch(`/grants/${grantId}`, { accessEnabled: enabled });
    await refreshState();
  },
  async setPermission(grantId: string, key: PermissionKey, value: boolean) {
    await patch(`/grants/${grantId}`, { permission: key, value });
    await refreshState();
  },
  can(grant: Grant | null, key: PermissionKey) {
    return !!grant?.accessEnabled && !!grant.permissions[key];
  },
};

export const approvalService = {
  list(workspaceId: string) {
    return loadState().approvals.filter((a) => a.workspaceId === workspaceId);
  },
  async decide(id: string, status: "approved" | "rejected") {
    await patch(`/approvals/${id}`, { decision: status });
    await refreshState();
  },
};

export const calendarService = {
  list(workspaceId: string) {
    return loadState().calendar.filter((c) => c.workspaceId === workspaceId);
  },
  creatives(workspaceId: string) {
    return loadState().creatives.filter((c) => c.workspaceId === workspaceId);
  },
  async addItem(item: Omit<CalendarItem, "id" | "createdBy"> & { createdBy?: string }) {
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
  async schedulePost(input: {
    workspaceId: string;
    date: string;
    time: string;
    channel: CalendarItem["channel"];
    kind: CalendarItem["kind"];
    title: string;
    caption: string;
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
      status: "scheduled",
    });
    await refreshState();
    return row;
  },
};

export const copilotService = {
  history(workspaceId: string) {
    return loadState().chats.filter((c) => c.workspaceId === workspaceId);
  },
  async ask(workspaceId: string, content: string) {
    const result = await post<{ userMsg: ChatMessage; botMsg: ChatMessage }>("/copilot/ask", { workspaceId, content });
    await refreshState();
    return result;
  },
};

export const messageService = {
  threadsFor(userId: string) {
    return loadState().threads.filter((t) => t.participants.includes(userId));
  },
  messages(threadId: string) {
    return loadState().messages.filter((m) => m.threadId === threadId);
  },
  async send(threadId: string, body: string) {
    await post(`/threads/${threadId}/messages`, { body });
    await refreshState();
  },
  async sendWithFile(threadId: string, body: string, file: File) {
    const fd = new FormData();
    fd.append("body", body);
    fd.append("file", file);
    await postForm(`/threads/${threadId}/messages`, fd);
    await refreshState();
  },
};

export const deliverableService = {
  list(opts: { workspaceId?: string; freelancerId?: string }) {
    return loadState().deliverables.filter((d) => {
      if (opts.workspaceId && d.workspaceId !== opts.workspaceId) return false;
      if (opts.freelancerId && d.freelancerId !== opts.freelancerId) return false;
      return true;
    });
  },
  async submit(contractId: string, title: string, notes: string, file?: File, link?: string) {
    const row = file
      ? await this.upload("/deliverables", { contractId, title, notes, link, file })
      : await post<Deliverable>("/deliverables", { contractId, title, notes, link });
    await refreshState();
    return row;
  },
  async resubmit(id: string, input: { title?: string; notes?: string; link?: string; file?: File }) {
    if (input.file) {
      await this.upload(`/deliverables/${id}/revisions`, { ...input, file: input.file });
    } else {
      await post(`/deliverables/${id}/revisions`, { title: input.title, notes: input.notes, link: input.link });
    }
    await refreshState();
  },
  async review(id: string, decision: "approved" | "revision", comment?: string) {
    await post(`/deliverables/${id}/review`, { decision, comment });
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
    if (input.notes) fd.append("notes", input.notes);
    if (input.link) fd.append("link", input.link);
    fd.append("file", input.file);
    return postForm<Deliverable>(path, fd);
  },
};

export const contractService = {
  async milestone(id: string, action: "submit" | "approve" | "pay") {
    await patch(`/marketplace/milestones/${id}`, { action });
    await refreshState();
  },
  async openDispute(contractId: string, reason: string) {
    await post(`/contracts/${contractId}/disputes`, { reason });
    await refreshState();
  },
};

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
      aiUsed: s.users.reduce((a, u) => a + u.aiCreditsUsed, 0),
    };
  },
  async setUserStatus(id: string, status: User["status"]) {
    await patch(`/admin/users/${id}`, { status });
    await refreshState();
  },
  async updateUser(id: string, patchBody: Partial<{ status: User["status"]; plan: "starter" | "growth" | "scale"; aiCreditsLimit: number; aiCreditsUsed: number }>) {
    await patch(`/admin/users/${id}`, patchBody);
    await refreshState();
  },
  async vet(freelancerId: string, vetting: "approved" | "rejected") {
    await post(`/admin/freelancers/${freelancerId}/vetting`, { decision: vetting });
    await refreshState();
  },
  async resolveDispute(id: string) {
    await post(`/admin/disputes/${id}/resolve`, {});
    await refreshState();
  },
};

export const profileService = {
  async saveFreelancer(
    _id: string,
    patchBody: Partial<{ headline: string; bio: string; hourlyRate: number; location: string; availability: string; publicVisible: boolean; skills: Skill[]; platforms: Platform[] }>,
  ) {
    await patch("/profile", patchBody);
    await refreshState();
  },
  async uploadAvatar(file: File) {
    const fd = new FormData();
    fd.append("avatar", file);
    await postForm("/profile/avatar", fd);
    await refreshState();
  },
  async submitVetting(note?: string) {
    await post("/profile/vetting", { note });
    await refreshState();
  },
  async addPackage(_id: string, pkg: { name: string; price: number; detail: string }) {
    await post("/profile/packages", pkg);
    await refreshState();
  },
  async removePackage(id: string, name: string) {
    const profile = loadState().freelancers.find((f) => f.id === id);
    const pkg = (profile?.packages as Array<{ id?: string; name: string }> | undefined)?.find((p) => p.name === name);
    if (!pkg?.id) throw new Error("Package not found");
    await remove(`/profile/packages/${pkg.id}`);
    await refreshState();
  },
  async addPortfolio(_id: string, item: { title: string; caption: string; kind: "image" | "video"; hue: number; file?: File }) {
    if (item.file) {
      const fd = new FormData();
      fd.append("title", item.title);
      fd.append("caption", item.caption);
      fd.append("kind", item.kind);
      fd.append("hue", String(item.hue));
      fd.append("file", item.file);
      await postForm("/profile/portfolio", fd);
    } else {
      await post("/profile/portfolio", { title: item.title, caption: item.caption, kind: item.kind, hue: item.hue });
    }
    await refreshState();
  },
  async removePortfolio(_id: string, portfolioId: string) {
    await remove(`/profile/portfolio/${portfolioId}`);
    await refreshState();
  },
};

export const notifyService = {
  mine() {
    const u = currentUser();
    if (!u) return [];
    return loadState().notifications.filter((n) => n.userId === u.id);
  },
  async markRead(id: string) {
    mutate((s) => {
      const n = s.notifications.find((x) => x.id === id);
      if (n) n.read = true;
    });
    await post(`/notifications/${id}/read`);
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
  async directory() {
    return api<FreelancerProfile[]>("/public/freelancers");
  },
  async profile(id: string) {
    return api<FreelancerProfile>(`/public/freelancers/${id}`);
  },
};

export type { Approval };
