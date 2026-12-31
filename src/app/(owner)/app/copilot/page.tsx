"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { addDays, format, startOfMonth, startOfWeek } from "date-fns";
import { toast } from "sonner";
import {
  CalendarDays,
  Megaphone,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  SendHorizontal,
  Sparkles,
  Target,
  Trash2,
  TrendingUp,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Pagination } from "@/components/pagination";
import { CreativeArt } from "@/components/creative-art";
import { LogoMark } from "@/components/brand";
import { calendarService, copilotService, type CopilotConversation } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import { when } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CalendarItem, ChatMessage, CopilotCard, Creative, Paginated } from "@/shared/types/domain";

/** Quick prompts — English keywords always passed to API so sandbox branches trigger even in Arabic UI. */
const quickChips = [
  { label: "Spend summary", prompt: "Show blended ROAS summary" },
  { label: "Audit waste", prompt: "Audit wasted spend in my campaigns" },
  { label: "2-week plan", prompt: "Build a 2-week content plan" },
  { label: "Creative + caption", prompt: "Generate a creative and caption" },
  { label: "Hire talent", prompt: "Find a freelancer to hire" },
];

const suggestions = [
  {
    icon: TrendingUp,
    title: "Audit wasted spend",
    desc: "Find the weakest campaign and what to pause",
    prompt: "Audit wasted spend in my campaigns",
  },
  {
    icon: CalendarDays,
    title: "Build a 2-week plan",
    desc: "8 reviewable drafts across platforms",
    prompt: "Build a 2-week content plan",
  },
  {
    icon: Sparkles,
    title: "Generate a creative",
    desc: "SVG concept + caption in your library",
    prompt: "Generate a creative and caption",
  },
  {
    icon: UserRound,
    title: "Hire a freelancer",
    desc: "Ranked by skill, platform and rating",
    prompt: "Find a freelancer to hire",
  },
];

const creativePlatforms: Creative["platform"][] = ["instagram", "facebook", "tiktok"];

function CreativeThumb({ creative, className }: { creative: Creative; className?: string }) {
  if (creative.path && creative.mimeType?.startsWith("video/")) {
    return <video src={creative.path} className={cn("h-full w-full object-cover", className)} muted playsInline />;
  }
  if (creative.path) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={creative.path} alt={creative.title} className={cn("h-full w-full object-cover", className)} />;
  }
  return <CreativeArt hue={creative.hue} title={creative.headline ?? creative.title} className={cn("h-full w-full rounded-none", className)} />;
}

function formatMsgTime(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : format(d, "HH:mm");
}

export default function CopilotPage() {
  const { user, refresh } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  const [conversations, setConversations] = useState<CopilotConversation[]>([]);
  const [legacyCount, setLegacyCount] = useState(0);
  const [provider, setProvider] = useState<"sandbox" | "deepseek">("sandbox");
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [convLoading, setConvLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [sandboxNoteDismissed, setSandboxNoteDismissed] = useState(false);

  const [renameTarget, setRenameTarget] = useState<CopilotConversation | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CopilotConversation | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [previewModal, setPreviewModal] = useState<Creative | null>(null);

  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Creative | null>(null);
  const [studioTab, setStudioTab] = useState<"studio" | "library" | "calendar">("studio");
  const [open, setOpen] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [sched, setSched] = useState({ date: format(new Date(), "yyyy-MM-dd"), time: "10:00", channel: "instagram" as CalendarItem["channel"] });

  const [libPlatform, setLibPlatform] = useState<Creative["platform"] | "all">("all");
  const [libKind, setLibKind] = useState<"generated" | "upload" | "all">("all");
  const [libQ, setLibQ] = useState("");
  const debouncedLibQ = useDebounced(libQ, 300);
  const [libPage, setLibPage] = useState(1);
  const [libraryRes, setLibraryRes] = useState<Paginated<Creative> | null>(null);
  const [libLoading, setLibLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadKey, setUploadKey] = useState(0);
  const [uploadForm, setUploadForm] = useState<{
    title: string;
    caption: string;
    headline: string;
    platform: Creative["platform"];
    file: File | null;
  }>({ title: "", caption: "", headline: "", platform: "instagram", file: null });

  const activeChatRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const tempIdRef = useRef(0);
  const busyRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const items = useMemo(() => db.calendar.filter((c) => c.workspaceId === ws), [db, ws]);
  const library = libraryRes?.items ?? [];
  const outOfCredits = user ? user.aiCreditsUsed >= user.aiCreditsLimit : false;

  // Keep phone preview pointed at first creative once per workspace (render-safe derived state sync).
  const firstCreative = ws ? (db.creatives.find((c) => c.workspaceId === ws) ?? null) : null;
  const previewSyncKey = `${ws}|${preview?.id ?? ""}|${firstCreative?.id ?? ""}`;
  const [prevPreviewSyncKey, setPrevPreviewSyncKey] = useState<string | null>(null);
  if (prevPreviewSyncKey !== previewSyncKey) {
    setPrevPreviewSyncKey(previewSyncKey);
    if (ws && !preview && firstCreative) setPreview(firstCreative);
  }

  // Initial load of chat sessions for this workspace.
  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const load = async () => {
      try {
        const data = await copilotService.listConversations(ws);
        if (!alive) return;
        setConversations(data.conversations);
        setLegacyCount(data.legacyCount);
        setProvider(data.provider);
        const initialId = data.conversations[0]?.id ?? (data.legacyCount > 0 ? "legacy" : null);
        activeChatRef.current = initialId;
        setActiveChatId(initialId);
        if (initialId) {
          const list =
            initialId === "legacy"
              ? await copilotService.fetchHistory(ws, true)
              : (await copilotService.fetchConversation(initialId)).messages;
          if (!alive || activeChatRef.current !== initialId) return;
          setMessages(list);
        }
      } catch (err) {
        if (alive) toast.error((err as Error).message);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [ws]);

  // Smooth auto-scroll to newest message / typing indicator (external DOM sync only).
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, busy, convLoading]);

  // Creative library query — unchanged data source & pagination contract.
  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setLibLoading(true);
      await calendarService
        .listCreatives({ workspaceId: ws, platform: libPlatform, kind: libKind, q: debouncedLibQ, page: libPage, perPage: 6 })
        .then((res) => {
          if (!alive) return;
          if (res.items.length === 0 && libPage > 1 && res.meta.totalPages < libPage) {
            setLibPage(Math.max(1, res.meta.totalPages));
            return;
          }
          setLibraryRes(res);
        })
        .catch((err) => {
          if (alive) toast.error((err as Error).message);
        })
        .finally(() => {
          if (alive) setLibLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [ws, libPlatform, libKind, debouncedLibQ, libPage, db]);

  const monthStart = startOfMonth(new Date());
  const gridStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const days = useMemo(() => Array.from({ length: 35 }, (_, i) => addDays(gridStart, i)), [gridStart]);

  if (!user || !ws) return null;

  const workspaceName = db.workspaces.find((w) => w.id === ws)?.name ?? "your workspace";

  function refreshConversationList() {
    return copilotService
      .listConversations(ws)
      .then((d) => {
        setConversations(d.conversations);
        setLegacyCount(d.legacyCount);
      })
      .catch(() => undefined);
  }

  function startNewChat() {
    loadSeqRef.current += 1;
    activeChatRef.current = null;
    setActiveChatId(null);
    setMessages([]);
    setConvLoading(false);
    setSidebarOpen(false);
    setText("");
    setTimeout(() => textareaRef.current?.focus(), 50);
  }

  function selectChat(id: string | null) {
    const seq = ++loadSeqRef.current;
    activeChatRef.current = id;
    setActiveChatId(id);
    setSidebarOpen(false);
    setText("");
    setConvLoading(true);
    const load = async () => {
      try {
        const list =
          id === null
            ? []
            : id === "legacy"
              ? await copilotService.fetchHistory(ws, true)
              : (await copilotService.fetchConversation(id)).messages;
        if (loadSeqRef.current !== seq || activeChatRef.current !== id) return;
        setMessages(list);
      } catch (err) {
        if (loadSeqRef.current === seq) toast.error((err as Error).message);
      } finally {
        if (loadSeqRef.current === seq) setConvLoading(false);
      }
    };
    void load();
  }

  async function send(override?: string) {
    const content = (override ?? text).trim();
    if (!content || busyRef.current) return;
    if (outOfCredits) {
      toast.error("AI credit limit reached — adjust plan or limit to continue");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    let tempId: string | null = null;
    let resolvedChatId = activeChatId;

    try {
      // Lazily persist a New chat session on first message so empty drafts never clutter history.
      if (resolvedChatId === null) {
        const created = await copilotService.createConversation(ws);
        resolvedChatId = created.id;
        setConversations((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
        if (activeChatRef.current === null) {
          activeChatRef.current = resolvedChatId;
          setActiveChatId(resolvedChatId);
        }
      }

      tempId = `tmp-local-${++tempIdRef.current}`;
      const optimistic: ChatMessage = {
        id: tempId,
        workspaceId: ws,
        userId: user!.id,
        role: "user",
        content,
        cards: [],
        createdAt: new Date().toISOString(),
      };
      if (activeChatRef.current === resolvedChatId) {
        setMessages((prev) => [...prev, optimistic]);
        setText("");
      }

      const res = await copilotService.ask(ws, content, resolvedChatId === "legacy" ? undefined : resolvedChatId);
      if (res.provider === "sandbox" || res.provider === "deepseek") setProvider(res.provider);

      if (activeChatRef.current === resolvedChatId) {
        setMessages((prev) => [...prev.filter((m) => m.id !== tempId), res.userMsg, res.botMsg]);
      } else {
        // User switched chats while AI was thinking — ensure current chat view stays accurate.
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
      }

      if (resolvedChatId !== "legacy") {
        void refreshConversationList();
      }

      if (res.createdCreative || res.creativeId) {
        const creatives = calendarService.creatives(ws);
        const latest = creatives.find((c) => c.id === res.creativeId) ?? creatives[0];
        if (latest) setPreview(latest);
      }
      await refresh().catch(() => undefined);
    } catch (err) {
      if (tempId) setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setText((prev) => prev || content);
      toast.error((err as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      textareaRef.current?.focus();
    }
  }

  async function submitRename(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget) return;
    const title = renameValue.trim();
    if (!title) return;
    setRenameBusy(true);
    try {
      const updated = await copilotService.renameConversation(renameTarget.id, title);
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setRenameTarget(null);
      toast.success("Chat renamed");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setRenameBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await copilotService.deleteConversation(deleteTarget.id);
      const id = deleteTarget.id;
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeChatId === id) startNewChat();
      setDeleteTarget(null);
      toast.success("Chat deleted");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  }

  function openScheduleFor(c: Creative) {
    setPreview(c);
    setSched({ date: format(new Date(), "yyyy-MM-dd"), time: "10:00", channel: "instagram" });
    setPreviewModal(null);
    setOpen(true);
  }

  function resolveCreativeForCard(card: CopilotCard): Creative | null {
    if (card.creativeId) return db.creatives.find((c) => c.id === card.creativeId) ?? null;
    return (
      db.creatives.find(
        (c) => c.workspaceId === ws && (c.title === card.title || (card.meta?.headline && c.headline === card.meta.headline)),
      ) ?? null
    );
  }

  function renderCard(card: CopilotCard, idx: number) {
    if (card.kind === "metric") {
      return (
        <div key={idx} className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-muted-foreground">{card.title}</p>
            <TrendingUp className="h-4 w-4 text-primary-700" />
          </div>
          <p className="mt-1 font-display text-2xl font-extrabold text-foreground">{card.body}</p>
          {card.meta && (
            <div className="mt-3 grid grid-cols-3 gap-2 border-t border-border/70 pt-3 text-xs">
              <div>
                <p className="text-[11px] text-muted-foreground">Spend</p>
                <p className="font-semibold text-foreground">{card.meta.spend ?? "—"}</p>
              </div>
              <div>
                <p className="text-[11px] text-muted-foreground">Revenue</p>
                <p className="font-semibold text-foreground">{card.meta.revenue ?? "—"}</p>
              </div>
              <div>
                <p className="text-[11px] text-muted-foreground">CTR</p>
                <p className="font-semibold text-foreground">{card.meta.ctr ?? "—"}</p>
              </div>
            </div>
          )}
        </div>
      );
    }

    if (card.kind === "creative") {
      const creative = resolveCreativeForCard(card);
      return (
        <div key={idx} className="flex flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-card p-3 sm:flex-row sm:items-center">
          {creative && (
            <button
              type="button"
              onClick={() => setPreviewModal(creative)}
              className="h-32 w-full shrink-0 overflow-hidden rounded-xl bg-muted sm:h-24 sm:w-20"
              aria-label="Preview"
            >
              <CreativeThumb creative={creative} />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-primary-700">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Creative</span>
            </div>
            <p className="mt-0.5 text-sm font-bold text-foreground">{card.title}</p>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{card.body}</p>
            {creative && (
              <div className="mt-2.5 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setPreviewModal(creative)}>
                  View creative
                </Button>
                <Button size="sm" variant="ghost" onClick={() => openScheduleFor(creative)}>
                  <CalendarDays className="h-3.5 w-3.5" /> Place on calendar
                </Button>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (card.kind === "plan") {
      return (
        <div key={idx} className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary-700">
              <CalendarDays className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-foreground">{card.title}</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{card.body}</p>
              <Button size="sm" variant="outline" className="mt-3" asChild>
                <Link href="/app/calendar">
                  Open content calendar <CalendarDays className="h-3.5 w-3.5" />
                </Link>
              </Button>
            </div>
          </div>
        </div>
      );
    }

    // campaign / freelancer / generic cards
    const Icon = card.kind === "campaign" ? Megaphone : card.kind === "freelancer" ? UserRound : Target;
    const actionLabel = card.meta?.action ?? (card.kind === "campaign" ? "Open in Ads manager" : card.kind === "freelancer" ? "Open profile" : "Open");
    return (
      <div key={idx} className="flex items-start gap-3 rounded-2xl border border-border bg-card p-4">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted text-foreground ring-1 ring-border/60">
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-foreground">{card.title}</p>
          {card.body && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{card.body}</p>}
          {card.href && (
            <Link href={card.href} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary-700 hover:underline">
              {actionLabel} →
            </Link>
          )}
        </div>
      </div>
    );
  }

  function renderChatList(inDrawer = false) {
    const itemsList: Array<{ id: string | null; title: string; key: string; isLegacy?: boolean }> = [];
    if (legacyCount > 0 || activeChatId === "legacy") {
      itemsList.push({ id: "legacy", title: "Earlier messages", key: "legacy", isLegacy: true });
    }
    for (const c of conversations) {
      if (c.messageCount === 0 && activeChatId !== c.id && !inDrawer) {
        // Hide empty sessions created before sending a first message.
        continue;
      }
      itemsList.push({ id: c.id, title: c.title, key: c.id });
    }

    return (
      <div className="flex h-full flex-col">
        <div className="p-3">
          <Button className="w-full justify-start gap-2" onClick={startNewChat}>
            <Plus className="h-4 w-4" /> New chat
          </Button>
        </div>
        <p className="px-4 pb-2 pt-1 text-[11px] font-semibold text-muted-foreground">Recent chats</p>
        <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-3">
          {itemsList.length === 0 && <p className="px-3 py-4 text-xs text-muted-foreground">No chats yet</p>}
          {itemsList.map((item) => {
            const active = activeChatId === item.id;
            const conv = conversations.find((c) => c.id === item.id);
            return (
              <div
                key={item.key}
                className={cn(
                  "group relative flex items-center gap-2 rounded-xl border px-2.5 py-2 text-sm transition-colors",
                  active
                    ? "border-primary/25 bg-primary/10 text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <button type="button" onClick={() => selectChat(item.id)} className="flex min-w-0 flex-1 items-center gap-2 text-start">
                  <MessageSquare className={cn("h-3.5 w-3.5 shrink-0", active ? "text-primary-700" : "text-muted-foreground")} />
                  <span className={cn("truncate text-xs", active ? "font-semibold text-foreground" : "font-medium")}>{item.title}</span>
                </button>
                {conv && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      aria-label="Rename chat"
                      title="Rename chat"
                      onClick={() => {
                        setRenameTarget(conv);
                        setRenameValue(conv.title);
                      }}
                      className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label="Delete chat"
                      title="Delete chat"
                      onClick={() => setDeleteTarget(conv)}
                      className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="border-t border-border bg-card/70 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground">AI credits</span>
            <span className="font-bold text-foreground">
              {user!.aiCreditsUsed}/{user!.aiCreditsLimit}
            </span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", outOfCredits ? "bg-destructive" : "bg-brand-orange")}
              style={{ width: `${user!.aiCreditsLimit > 0 ? Math.min(100, (user!.aiCreditsUsed / user!.aiCreditsLimit) * 100) : 0}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">1 credit per message</p>
        </div>
      </div>
    );
  }

  const activeTitle =
    activeChatId === "legacy"
      ? "Earlier messages"
      : activeChatId
        ? conversations.find((c) => c.id === activeChatId)?.title ?? "New chat"
        : "New chat";

  async function schedulePreview(e: React.FormEvent) {
    e.preventDefault();
    if (!preview) return;
    if (!sched.date || !sched.time) {
      toast.error("Pick a date and time.");
      return;
    }
    setScheduling(true);
    try {
      await calendarService.addItem({
        workspaceId: ws,
        date: sched.date,
        time: sched.time,
        channel: sched.channel,
        kind: "organic",
        title: preview.title,
        caption: preview.caption,
        status: "scheduled",
      });
      toast.success("Scheduled");
      setOpen(false);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setScheduling(false);
    }
  }

  async function removeCreative(c: Creative) {
    if (!window.confirm(`Delete creative "${c.title}"?`)) return;
    setDeletingId(c.id);
    try {
      await calendarService.deleteCreative(c.id);
      if (preview?.id === c.id) setPreview(null);
      if (library.length === 1 && libPage > 1) setLibPage(libPage - 1);
      toast.success("Creative deleted");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDeletingId(null);
    }
  }

  async function submitUpload(e: React.FormEvent) {
    e.preventDefault();
    const title = uploadForm.title.trim();
    if (!title) {
      toast.error("Title is required.");
      return;
    }
    if (!uploadForm.file) {
      toast.error("Choose an image or video to upload.");
      return;
    }
    setUploadBusy(true);
    try {
      const created = await calendarService.uploadCreative({
        workspaceId: ws,
        title,
        caption: uploadForm.caption.trim() || null,
        headline: uploadForm.headline.trim() || null,
        platform: uploadForm.platform,
        file: uploadForm.file,
      });
      setPreview(created);
      toast.success("Creative uploaded");
      setUploadOpen(false);
      setUploadForm({ title: "", caption: "", headline: "", platform: "instagram", file: null });
      setUploadKey((k) => k + 1);
      setLibPage(1);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setUploadBusy(false);
    }
  }

  return (
    <div className="flex h-[calc(100dvh-7.5rem)] min-h-[560px] overflow-hidden rounded-2xl border border-border bg-card shadow-card">
      {/* Desktop chat history sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-e border-border bg-muted/25 md:flex xl:w-72">{renderChatList()}</aside>

      {/* Mobile/tablet chat history drawer */}
      <Dialog open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <DialogContent className="w-[min(340px,calc(100%-2rem))] p-0">
          <div className="flex items-center border-b border-border px-4 py-3.5">
            <DialogTitle className="text-base">Chats</DialogTitle>
          </div>
          <div className="max-h-[70vh] overflow-hidden rounded-b-2xl">{renderChatList(true)}</div>
        </DialogContent>
      </Dialog>

      {/* Main chat column */}
      <section className="flex min-w-0 flex-1 flex-col bg-background/40">
        <header className="border-b border-border bg-card">
          <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-border bg-card text-foreground md:hidden"
                aria-label="Chats"
              >
                <PanelLeft className="h-4 w-4" />
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="truncate font-display text-base font-bold text-foreground sm:text-lg">{activeTitle}</h1>
                  <Badge variant={provider === "sandbox" ? "muted" : "accent"} className="shrink-0 text-[10px]">
                    {provider === "sandbox" ? "Sandbox AI" : "DeepSeek"}
                  </Badge>
                </div>
                <p className="truncate text-xs text-muted-foreground">Grounded in {workspaceName}&apos;s live metrics</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button size="sm" variant="outline" onClick={startNewChat} className="md:hidden" aria-label="New chat">
                <Plus className="h-4 w-4" />
              </Button>
              <Button
                size="sm"
                variant={studioOpen ? "secondary" : "outline"}
                onClick={() => {
                  setStudioOpen((v) => !v);
                  if (!studioOpen) setStudioTab("studio");
                }}
              >
                <PanelRight className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Studio &amp; library</span>
              </Button>
            </div>
          </div>
          {provider === "sandbox" && !sandboxNoteDismissed && (
            <div className="flex items-center justify-between gap-3 border-t border-border/60 bg-muted/40 px-4 py-2 text-xs text-muted-foreground sm:px-6">
              <p className="leading-relaxed">
                Sandbox mode — template answers for spend audits, plans, creatives &amp; hiring. Add DEEPSEEK_API_KEY for full conversational AI.
              </p>
              <button
                type="button"
                onClick={() => setSandboxNoteDismissed(true)}
                aria-label="Close"
                className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </header>

        {/* Messages / Welcome state */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl">
            {convLoading ? (
              <div className="py-16 text-center text-sm text-muted-foreground">Loading chats…</div>
            ) : messages.length === 0 && !busy ? (
              <div className="py-4 sm:py-8">
                <div className="text-center">
                  <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
                    <LogoMark className="h-9 w-9" />
                  </span>
                  <h2 className="mt-4 font-display text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
                    How can I help your marketing today?
                  </h2>
                  <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-muted-foreground">
                    Ask about your spend, plans, creatives, or who to hire — grounded in your workspace data.
                  </p>
                </div>
                <div className="mt-8 grid gap-3 sm:grid-cols-2">
                  {suggestions.map((s) => (
                    <button
                      key={s.title}
                      type="button"
                      disabled={busy}
                      onClick={() => send(s.prompt)}
                      className="rw-card-interactive rounded-2xl border border-border bg-card p-4 text-start shadow-xs hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary-700">
                          <s.icon className="h-4 w-4" />
                        </span>
                        <span className="font-display text-sm font-bold text-foreground">{s.title}</span>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{s.desc}</p>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                {messages.map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} className="flex justify-end">
                      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl border border-transparent bg-navy px-4 py-3 text-sm leading-relaxed text-white shadow-xs dark:border-white/10 sm:max-w-[78%]">
                        {m.content}
                        {m.createdAt && (
                          <p className="mt-1.5 text-end text-[10px] text-white/55">
                            {formatMsgTime(m.createdAt)}
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="flex items-start gap-3">
                      <span className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary/10 ring-1 ring-primary/15">
                        <LogoMark className="h-6 w-6" />
                      </span>
                      <div className="min-w-0 flex-1 space-y-2.5">
                        <div className="whitespace-pre-wrap break-words rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-7 text-card-foreground shadow-xs">
                          {m.content}
                        </div>
                        {m.cards && m.cards.length > 0 && <div className="space-y-2">{m.cards.map((c, i) => renderCard(c, i))}</div>}
                        <p className="ps-1 text-[10px] text-muted-foreground">
                          {formatMsgTime(m.createdAt)}
                        </p>
                      </div>
                    </div>
                  ),
                )}
                {busy && (
                  <div className="flex items-start gap-3">
                    <span className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary/10 ring-1 ring-primary/15">
                      <LogoMark className="h-6 w-6" />
                    </span>
                    <div className="flex items-center gap-2.5 rounded-2xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground shadow-xs">
                      <span className="flex items-center gap-1">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-orange" />
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-orange [animation-delay:150ms]" />
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-orange [animation-delay:300ms]" />
                      </span>
                      <span>Copilot is thinking…</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Composer */}
        <div className="border-t border-border bg-card px-4 py-3 sm:px-6 sm:py-4">
          <div className="mx-auto max-w-3xl">
            <div className="no-scrollbar mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
              {quickChips.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={busy || outOfCredits}
                  onClick={() => send(chip.prompt)}
                  className="shrink-0 rounded-full border border-border bg-background px-3 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
                >
                  {chip.label}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
              className="flex items-end gap-2 rounded-2xl border border-input bg-card p-2 shadow-xs transition-all focus-within:border-ring focus-within:ring-4 focus-within:ring-ring/10"
            >
              <Textarea
                ref={textareaRef}
                rows={1}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder="Ask about spend, creatives, hiring…"
                aria-label="Message Copilot"
                className="max-h-40 min-h-[44px] flex-1 resize-none border-0 bg-transparent p-2.5 shadow-none focus-visible:border-transparent focus-visible:ring-0"
              />
              <Button
                type="submit"
                size="icon"
                disabled={busy || !text.trim() || outOfCredits}
                aria-label="Send message"
                className="h-11 w-11 shrink-0"
              >
                <SendHorizontal className="h-4 w-4 rtl:rotate-180" />
              </Button>
            </form>
            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>Enter to send · Shift+Enter for new line</span>
              <span className={cn(outOfCredits && "font-semibold text-destructive")}>
                {outOfCredits ? "You are out of AI credits. Ask an admin to increase your limit." : "1 credit per message"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Studio drawer/panel — preserves phone preview, creative library, upload, calendar */}
      {studioOpen && (
        <>
          <div className="fixed inset-0 z-30 bg-navy/40 xl:hidden" onClick={() => setStudioOpen(false)} />
          <aside className="fixed inset-y-0 end-0 z-40 flex w-full max-w-[460px] flex-col border-s border-border bg-card shadow-pop xl:static xl:z-auto xl:h-auto xl:w-[400px] xl:max-w-none xl:shadow-none">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <p className="font-display text-sm font-bold text-foreground">Studio &amp; library</p>
              <Button size="sm" variant="ghost" onClick={() => setStudioOpen(false)} aria-label="Close studio">
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex gap-1.5 border-b border-border px-3 py-2">
              <Button size="sm" variant={studioTab === "studio" ? "default" : "ghost"} onClick={() => setStudioTab("studio")}>
                Live studio
              </Button>
              <Button size="sm" variant={studioTab === "library" ? "default" : "ghost"} onClick={() => setStudioTab("library")}>
                Creative library
              </Button>
              <Button size="sm" variant={studioTab === "calendar" ? "default" : "ghost"} onClick={() => setStudioTab("calendar")}>
                Content calendar
              </Button>
            </div>

            {studioTab === "studio" && (
              <div className="flex-1 space-y-5 overflow-y-auto p-4">
                <div>
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Phone preview</p>
                  <div className="mx-auto mt-3 w-[220px] rounded-[2rem] border-4 border-zinc-900 bg-zinc-900 p-2 shadow-pop">
                    <div className="overflow-hidden rounded-[1.4rem] bg-white text-zinc-900">
                      <div className="flex items-center gap-2 px-3 py-2 text-xs">
                        <div className="h-6 w-6 rounded-full bg-brand-orange" />
                        <span className="font-semibold">{workspaceName.slice(0, 22)}</span>
                      </div>
                      {preview ? (
                        preview.path && preview.mimeType?.startsWith("video/") ? (
                          <video
                            src={preview.path}
                            className="aspect-[4/5] w-full object-cover"
                            style={preview.aspectRatio && /^\d+:\d+$/.test(preview.aspectRatio) ? { aspectRatio: preview.aspectRatio.replace(":", " / ") } : undefined}
                            controls
                            muted
                            playsInline
                          />
                        ) : preview.path ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={preview.path}
                            alt={preview.title}
                            className="aspect-[4/5] w-full object-cover"
                            style={preview.aspectRatio && /^\d+:\d+$/.test(preview.aspectRatio) ? { aspectRatio: preview.aspectRatio.replace(":", " / ") } : undefined}
                          />
                        ) : (
                          <CreativeArt hue={preview.hue} title={preview.headline ?? preview.title} className="aspect-[4/5] rounded-none" />
                        )
                      ) : (
                        <div className="aspect-[4/5] bg-muted" />
                      )}
                      <div className="p-3 text-xs">
                        <p className="font-semibold">{preview?.headline ?? preview?.title ?? "Generate a creative"}</p>
                        <p className="mt-1 text-muted-foreground">{preview?.caption}</p>
                      </div>
                    </div>
                  </div>
                  {preview && (
                    <Button className="mt-4 w-full" onClick={() => openScheduleFor(preview)}>
                      Place on calendar
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-background p-3">
                  <p className="text-xs font-medium text-muted-foreground">Have your own image or video?</p>
                  <Button size="sm" variant="outline" onClick={() => setUploadOpen(true)}>
                    <Upload className="h-3.5 w-3.5" /> Upload
                  </Button>
                </div>
              </div>
            )}

            {studioTab === "library" && (
              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Creative library</p>
                  <Button size="sm" variant="outline" onClick={() => setUploadOpen(true)}>
                    <Upload className="h-3.5 w-3.5" /> Upload
                  </Button>
                </div>
                <Input
                  placeholder="Search creatives"
                  value={libQ}
                  onChange={(e) => {
                    setLibQ(e.target.value);
                    setLibPage(1);
                  }}
                />
                <div className="grid grid-cols-2 gap-2">
                  <Select
                    value={libPlatform}
                    onValueChange={(v) => {
                      setLibPlatform(v as Creative["platform"] | "all");
                      setLibPage(1);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All platforms</SelectItem>
                      {creativePlatforms.map((p) => (
                        <SelectItem key={p} value={p}>
                          {p}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select
                    value={libKind}
                    onValueChange={(v) => {
                      setLibKind(v as "generated" | "upload" | "all");
                      setLibPage(1);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All kinds</SelectItem>
                      <SelectItem value="generated">Generated</SelectItem>
                      <SelectItem value="upload">Upload</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {library.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    {libLoading ? "Loading creatives…" : "No creatives match these filters."}
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    {library.map((c) => (
                      <div key={c.id} className={cn("overflow-hidden rounded-xl border bg-card", preview?.id === c.id ? "border-primary ring-2 ring-ring/20" : "border-border")}>
                        <button type="button" onClick={() => setPreview(c)} className="block w-full text-start">
                          <div className="h-24 w-full overflow-hidden bg-muted">
                            <CreativeThumb creative={c} />
                          </div>
                          <div className="p-2">
                            <p className="truncate text-xs font-medium text-foreground">{c.title}</p>
                            <p className="truncate text-[11px] text-muted-foreground">{c.caption}</p>
                            <p className="mt-0.5 text-[10px] text-muted-foreground">{when(c.createdAt)}</p>
                          </div>
                        </button>
                        <div className="flex items-center justify-between border-t border-border px-2 py-1">
                          <Badge variant="muted" className="text-[10px]">
                            {c.kind === "upload" ? "upload" : "generated"}
                          </Badge>
                          <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" disabled={deletingId === c.id} onClick={() => removeCreative(c)}>
                            Delete
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <Pagination meta={libraryRes?.meta} onPage={setLibPage} />
              </div>
            )}

            {studioTab === "calendar" && (
              <div className="flex-1 overflow-y-auto p-4">
                <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-muted-foreground">
                  {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                    <div key={d}>{d}</div>
                  ))}
                </div>
                <div className="mt-1 grid grid-cols-7 gap-1">
                  {days.map((d) => {
                    const key = format(d, "yyyy-MM-dd");
                    const dayItems = items.filter((i) => i.date === key);
                    return (
                      <div key={key} className="min-h-20 rounded-lg border border-border bg-background p-1">
                        <p className="text-[10px] text-muted-foreground">{format(d, "d")}</p>
                        {dayItems.map((i) => (
                          <div key={i.id} className="mt-1 truncate rounded bg-primary/10 px-1 text-[10px] text-primary-700">
                            {i.channel} · {i.title}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>
        </>
      )}

      {/* Preview modal for creative cards inside chat */}
      <Dialog open={Boolean(previewModal)} onOpenChange={(v) => !v && setPreviewModal(null)}>
        <DialogContent className="w-[min(440px,calc(100%-2rem))]">
          <DialogTitle>{previewModal?.title}</DialogTitle>
          <DialogDescription>{previewModal?.caption}</DialogDescription>
          {previewModal && (
            <div className="mt-4 overflow-hidden rounded-2xl border border-border bg-muted">
              <CreativeThumb creative={previewModal} className="max-h-[50vh] w-full object-contain" />
            </div>
          )}
          {previewModal && (
            <Button className="mt-4 w-full" onClick={() => openScheduleFor(previewModal)}>
              Place on calendar
            </Button>
          )}
        </DialogContent>
      </Dialog>

      {/* Rename chat dialog */}
      <Dialog open={Boolean(renameTarget)} onOpenChange={(v) => !v && setRenameTarget(null)}>
        <DialogContent className="w-[min(420px,calc(100%-2rem))]">
          <DialogTitle>Rename conversation</DialogTitle>
          <form className="mt-4 space-y-4" onSubmit={submitRename}>
            <div className="space-y-2">
              <Label htmlFor="rename-chat-input">Chat name</Label>
              <Input id="rename-chat-input" autoFocus value={renameValue} maxLength={80} onChange={(e) => setRenameValue(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setRenameTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={renameBusy || !renameValue.trim()}>
                {renameBusy ? "…" : "Save"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete chat dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <DialogContent className="w-[min(440px,calc(100%-2rem))]">
          <DialogTitle>Delete this chat?</DialogTitle>
          <DialogDescription>
            Messages in this chat will be removed from your history. Campaigns and calendar items already created are not affected.
          </DialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDelete} disabled={deleteBusy}>
              {deleteBusy ? "…" : "Delete"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Schedule dialog (unchanged fields & handlers) */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Schedule this post</DialogTitle>
          <form className="mt-3 space-y-3" onSubmit={schedulePreview}>
            <Input type="date" value={sched.date} onChange={(e) => setSched({ ...sched, date: e.target.value })} />
            <Input type="time" value={sched.time} onChange={(e) => setSched({ ...sched, time: e.target.value })} />
            <Select value={sched.channel} onValueChange={(v) => setSched({ ...sched, channel: v as CalendarItem["channel"] })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="instagram">Instagram</SelectItem>
                <SelectItem value="facebook">Facebook</SelectItem>
                <SelectItem value="tiktok">TikTok</SelectItem>
              </SelectContent>
            </Select>
            <Button type="submit" className="w-full" disabled={scheduling}>
              {scheduling ? "Scheduling…" : "Schedule"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Upload dialog (unchanged fields & handlers) */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent>
          <DialogTitle>Upload a creative</DialogTitle>
          <form className="mt-4 space-y-3" onSubmit={submitUpload}>
            <div className="space-y-1">
              <Label>Title</Label>
              <Input required value={uploadForm.title} onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })} placeholder="Serum before/after" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Platform</Label>
                <Select value={uploadForm.platform} onValueChange={(v) => setUploadForm({ ...uploadForm, platform: v as Creative["platform"] })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {creativePlatforms.map((p) => (
                      <SelectItem key={p} value={p}>
                        {p}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>File</Label>
                <Input
                  key={uploadKey}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                  className="py-1.5 text-xs"
                  onChange={(e) => setUploadForm({ ...uploadForm, file: e.target.files?.[0] ?? null })}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Headline</Label>
              <Input value={uploadForm.headline} onChange={(e) => setUploadForm({ ...uploadForm, headline: e.target.value })} placeholder="Glow in 14 days" />
            </div>
            <div className="space-y-1">
              <Label>Caption</Label>
              <Textarea className="min-h-[72px]" value={uploadForm.caption} onChange={(e) => setUploadForm({ ...uploadForm, caption: e.target.value })} />
            </div>
            <Button type="submit" className="w-full" disabled={uploadBusy}>
              {uploadBusy ? "Uploading…" : "Upload creative"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
