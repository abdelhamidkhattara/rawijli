"use client";

import { useEffect, useMemo, useState } from "react";
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Pagination } from "@/components/pagination";
import { calendarService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import type { CalendarItem, Paginated } from "@/shared/types/domain";

type BadgeVariant = "default" | "accent" | "success" | "warning" | "destructive" | "outline" | "muted" | "meta" | "tiktok";

const channels: CalendarItem["channel"][] = ["instagram", "facebook", "tiktok"];
const filterStatuses: CalendarItem["status"][] = ["draft", "scheduled", "published", "pending_approval", "failed", "cancelled"];

function channelLabel(c: CalendarItem["channel"]) {
  return c === "instagram" ? "Instagram" : c === "facebook" ? "Facebook" : "TikTok";
}

function channelVariant(c: CalendarItem["channel"]): BadgeVariant {
  return c === "instagram" ? "accent" : c === "facebook" ? "meta" : "tiktok";
}

function kindVariant(k: CalendarItem["kind"]): BadgeVariant {
  return k === "ad" ? "default" : "outline";
}

function statusVariant(s: CalendarItem["status"]): BadgeVariant {
  return s === "published" ? "success" : s === "scheduled" ? "accent" : s === "pending_approval" ? "warning" : s === "failed" ? "destructive" : "muted";
}

function pillColor(it: CalendarItem) {
  if (it.status === "published") return "bg-success/10 text-success";
  if (it.kind === "ad") return "bg-primary/10 text-primary-800";
  if (it.status === "pending_approval") return "bg-warning/15 text-amber-800";
  return "bg-accent/10 text-accent";
}

interface CalendarForm {
  date: string;
  time: string;
  channel: CalendarItem["channel"];
  kind: CalendarItem["kind"];
  title: string;
  caption: string;
  status: CalendarItem["status"];
  creativeId: string;
}

function blankForm(date: string): CalendarForm {
  return {
    date,
    time: "10:00",
    channel: "instagram",
    kind: "organic",
    title: "",
    caption: "",
    status: "scheduled",
    creativeId: "none",
  };
}

type CalendarDialog = { mode: "create"; date?: string } | { mode: "edit"; item: CalendarItem };

export default function CalendarPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  const [view, setView] = useState<"month" | "list">("month");
  const [cursor, setCursor] = useState(() => startOfMonth(new Date()));
  const [channel, setChannel] = useState<CalendarItem["channel"] | "all">("all");
  const [kind, setKind] = useState<CalendarItem["kind"] | "all">("all");
  const [status, setStatus] = useState<CalendarItem["status"] | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<CalendarItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [dialog, setDialog] = useState<CalendarDialog | null>(null);
  const [form, setForm] = useState<CalendarForm>(() => blankForm(format(new Date(), "yyyy-MM-dd")));
  const [saving, setSaving] = useState(false);

  const gridStart = useMemo(() => startOfWeek(startOfMonth(cursor), { weekStartsOn: 1 }), [cursor]);
  const gridEnd = useMemo(() => endOfWeek(endOfMonth(cursor), { weekStartsOn: 1 }), [cursor]);
  const gridDays = useMemo(() => eachDayOfInterval({ start: gridStart, end: gridEnd }), [gridStart, gridEnd]);
  const gridFrom = format(gridStart, "yyyy-MM-dd");
  const gridTo = format(gridEnd, "yyyy-MM-dd");

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      const base = {
        workspaceId: ws,
        channel,
        kind,
        status,
        q: debouncedQ,
      };
      const request =
        view === "month"
          ? calendarService.query({ ...base, from: gridFrom, to: gridTo, page: 1, perPage: 100 })
          : calendarService.query({ ...base, page, perPage: 10 });
      await request
        .then((res) => {
          if (!alive) return;
          if (view === "list" && res.items.length === 0 && page > 1 && res.meta.totalPages < page) {
            setPage(Math.max(1, res.meta.totalPages));
            return;
          }
          setResult(res);
        })
        .catch((err) => {
          if (alive) toast.error((err as Error).message);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [ws, view, gridFrom, gridTo, channel, kind, status, debouncedQ, page, db]);

  if (!user || !ws) return null;

  const items = result?.items ?? [];
  const itemsByDate = new Map<string, CalendarItem[]>();
  for (const it of items) {
    const list = itemsByDate.get(it.date);
    if (list) list.push(it);
    else itemsByDate.set(it.date, [it]);
  }
  const creatives = db.creatives.filter((c) => c.workspaceId === ws);

  const statusOptions: CalendarItem["status"][] =
    dialog?.mode === "edit"
      ? dialog.item.status === "pending_approval" || form.status === "pending_approval"
        ? ["pending_approval", "draft", "scheduled", "published"]
        : ["draft", "scheduled", "published"]
      : ["draft", "scheduled"];

  function openCreate(date?: string) {
    setForm(blankForm(date ?? format(new Date(), "yyyy-MM-dd")));
    setDialog({ mode: "create", date });
  }

  function openEdit(item: CalendarItem) {
    setForm({
      date: item.date,
      time: item.time,
      channel: item.channel,
      kind: item.kind,
      title: item.title,
      caption: item.caption ?? "",
      status: item.status,
      creativeId: "none",
    });
    setDialog({ mode: "edit", item });
  }

  function applyCreative(id: string) {
    if (id === "none") {
      setForm((f) => ({ ...f, creativeId: "none" }));
      return;
    }
    const creative = creatives.find((c) => c.id === id);
    if (!creative) {
      setForm((f) => ({ ...f, creativeId: "none" }));
      return;
    }
    setForm((f) => ({
      ...f,
      creativeId: id,
      title: creative.title,
      caption: creative.caption ?? "",
      channel: creative.platform,
    }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!dialog) return;
    const title = form.title.trim();
    if (!title) {
      toast.error("Title is required.");
      return;
    }
    if (!form.date || !form.time) {
      toast.error("Pick a date and time.");
      return;
    }
    setSaving(true);
    try {
      if (dialog.mode === "create") {
        const nextStatus = form.status === "draft" ? "draft" : "scheduled";
        await calendarService.addItem({
          workspaceId: ws,
          date: form.date,
          time: form.time,
          channel: form.channel,
          kind: form.kind,
          title,
          caption: form.caption.trim() || null,
          status: nextStatus,
        });
        toast.success(nextStatus === "draft" ? "Draft saved" : "Scheduled");
        setDialog(null);
        setPage(1);
      } else {
        const item = dialog.item;
        const patch: {
          date?: string;
          time?: string;
          channel?: CalendarItem["channel"];
          kind?: CalendarItem["kind"];
          title?: string;
          caption?: string | null;
          status?: "draft" | "scheduled" | "published";
        } = {};
        if (form.date !== item.date) patch.date = form.date;
        if (form.time !== item.time) patch.time = form.time;
        if (form.channel !== item.channel) patch.channel = form.channel;
        if (form.kind !== item.kind) patch.kind = form.kind;
        if (title !== item.title) patch.title = title;
        const caption = form.caption.trim() || null;
        if (caption !== (item.caption ?? null)) patch.caption = caption;
        if (form.status !== item.status && (form.status === "draft" || form.status === "scheduled" || form.status === "published")) patch.status = form.status;
        if (Object.keys(patch).length === 0) {
          toast("No changes to save");
          setDialog(null);
          return;
        }
        await calendarService.updateItem(item.id, patch);
        toast.success("Calendar item updated");
        setDialog(null);
      }
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function removeItem(item: CalendarItem) {
    if (!window.confirm(`Delete "${item.title}" from the calendar?`)) return;
    setBusyId(item.id);
    try {
      await calendarService.deleteItem(item.id);
      if (dialog?.mode === "edit" && dialog.item.id === item.id) setDialog(null);
      toast.success("Calendar item deleted");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Content calendar</h1>
          <p className="text-sm text-muted-foreground">Plan organic posts and ads across Instagram, Facebook and TikTok.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border p-0.5">
            <Button
              size="sm"
              variant={view === "month" ? "default" : "ghost"}
              onClick={() => {
                setView("month");
                setPage(1);
              }}
            >
              Month
            </Button>
            <Button
              size="sm"
              variant={view === "list" ? "default" : "ghost"}
              onClick={() => {
                setView("list");
                setPage(1);
              }}
            >
              List
            </Button>
          </div>
          <Button onClick={() => openCreate()}>New item</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-xs"
          placeholder="Search calendar"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          value={channel}
          onValueChange={(v) => {
            setChannel(v as CalendarItem["channel"] | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All channels</SelectItem>
            {channels.map((c) => (
              <SelectItem key={c} value={c}>
                {channelLabel(c)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={kind}
          onValueChange={(v) => {
            setKind(v as CalendarItem["kind"] | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All kinds</SelectItem>
            <SelectItem value="organic">Organic</SelectItem>
            <SelectItem value="ad">Ad</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v as CalendarItem["status"] | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {filterStatuses.map((s) => (
              <SelectItem key={s} value={s}>
                {s.replace("_", " ")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {view === "month" && (
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="outline" onClick={() => setCursor(addMonths(cursor, -1))}>
              ← Prev
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCursor(startOfMonth(new Date()))}>
              Today
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCursor(addMonths(cursor, 1))}>
              Next →
            </Button>
          </div>
        )}
      </div>

      {view === "month" ? (
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{format(cursor, "MMMM yyyy")}</CardTitle>
            {loading && <span className="text-xs text-muted-foreground">Loading…</span>}
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <div className="min-w-[720px]">
                <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted-foreground">
                  {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                    <div key={d}>{d}</div>
                  ))}
                </div>
                <div className="mt-1 grid grid-cols-7 gap-1">
                  {gridDays.map((d) => {
                    const key = format(d, "yyyy-MM-dd");
                    const dayItems = itemsByDate.get(key) ?? [];
                    const inMonth = d.getMonth() === cursor.getMonth() && d.getFullYear() === cursor.getFullYear();
                    return (
                      <div
                        key={key}
                        className={`min-h-28 rounded-lg border p-1 ${inMonth ? "bg-background" : "bg-muted/40 text-muted-foreground"}`}
                      >
                        <div className="flex items-center justify-between">
                          <p className="px-1 text-[10px] text-muted-foreground">{format(d, "d")}</p>
                          <button
                            type="button"
                            aria-label={`Add item on ${key}`}
                            onClick={() => openCreate(key)}
                            className="grid h-4 w-4 place-items-center rounded text-xs leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            +
                          </button>
                        </div>
                        <div className="mt-1 space-y-1">
                          {dayItems.map((it) => (
                            <button
                              key={it.id}
                              type="button"
                              onClick={() => openEdit(it)}
                              className={`block w-full truncate rounded px-1 py-0.5 text-left text-[10px] ${pillColor(it)}`}
                            >
                              {it.time} · {channelLabel(it.channel)} · {it.title}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            {!loading && items.length === 0 && (
              <p className="mt-3 text-sm text-muted-foreground">No calendar items match these filters.</p>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {loading && items.length === 0 && <p className="text-sm text-muted-foreground">Loading calendar…</p>}
          {!loading && items.length === 0 && <p className="text-sm text-muted-foreground">No calendar items match these filters.</p>}
          {items.map((it) => (
            <Card key={it.id}>
              <CardContent className="flex flex-wrap items-start justify-between gap-3 pt-5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={channelVariant(it.channel)}>{channelLabel(it.channel)}</Badge>
                    <Badge variant={kindVariant(it.kind)}>{it.kind}</Badge>
                    <Badge variant={statusVariant(it.status)}>{it.status.replace("_", " ")}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {it.date} · {it.time}
                    </span>
                  </div>
                  <p className="mt-2 font-medium">{it.title}</p>
                  {it.caption && <p className="mt-1 text-sm text-muted-foreground">{it.caption}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => openEdit(it)}>
                    Edit
                  </Button>
                  <Button size="sm" variant="outline" disabled={busyId === it.id} onClick={() => removeItem(it)}>
                    Delete
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
          <Pagination meta={result?.meta} onPage={setPage} />
        </div>
      )}

      <Dialog
        open={!!dialog}
        onOpenChange={(v) => {
          if (!v) setDialog(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogTitle>{dialog?.mode === "edit" ? "Edit calendar item" : "New calendar item"}</DialogTitle>
          <form className="mt-4 space-y-3" onSubmit={save}>
            {dialog?.mode === "create" && (
              <div className="space-y-1">
                <Label>From creative</Label>
                <Select value={form.creativeId} onValueChange={applyCreative}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Start from scratch</SelectItem>
                    {creatives.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="cal-date">Date</Label>
                <Input id="cal-date" type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cal-time">Time</Label>
                <Input id="cal-time" type="time" required value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Channel</Label>
                <Select value={form.channel} onValueChange={(v) => setForm({ ...form, channel: v as CalendarItem["channel"] })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {channels.map((c) => (
                      <SelectItem key={c} value={c}>
                        {channelLabel(c)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Kind</Label>
                <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as CalendarItem["kind"] })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="organic">Organic</SelectItem>
                    <SelectItem value="ad">Ad</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v as CalendarItem["status"] })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {statusOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s.replace("_", " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {dialog?.mode === "edit" && form.status === "pending_approval" && (
                <p className="text-xs text-muted-foreground">
                  Pending approval items keep their state unless you choose a new status.
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="cal-title">Title</Label>
              <Input id="cal-title" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cal-caption">Caption</Label>
              <Textarea
                id="cal-caption"
                className="min-h-[72px]"
                value={form.caption}
                onChange={(e) => setForm({ ...form, caption: e.target.value })}
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" className="flex-1" disabled={saving}>
                {saving ? "Saving…" : dialog?.mode === "edit" ? "Save changes" : "Create item"}
              </Button>
              {dialog?.mode === "edit" && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || busyId === dialog.item.id}
                  onClick={() => removeItem(dialog.item)}
                >
                  Delete
                </Button>
              )}
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
