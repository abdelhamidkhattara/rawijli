import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { addDays, format, startOfMonth, startOfWeek } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { CreativeArt } from "@/components/creative-art";
import { calendarService, copilotService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import type { CalendarItem, Creative } from "@/types";

const prompts = [
  "Which campaign is wasting money?",
  "Give me a 2-week ad plan for the serum",
  "Generate an Instagram creative and caption",
  "Which freelancer should I hire next?",
];

export function CopilotPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user!.workspaceId!;
  const messages = db.chats.filter((c) => c.workspaceId === ws);
  const items = db.calendar.filter((c) => c.workspaceId === ws);
  const creatives = db.creatives.filter((c) => c.workspaceId === ws);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Creative | null>(creatives[0] ?? null);
  const [tab, setTab] = useState<"studio" | "calendar">("studio");
  const [open, setOpen] = useState(false);
  const [sched, setSched] = useState({ date: format(new Date(), "yyyy-MM-dd"), time: "10:00", channel: "instagram" as CalendarItem["channel"] });

  async function send(q?: string) {
    const content = (q ?? text).trim();
    if (!content) return;
    setBusy(true);
    setText("");
    try {
      const res = await copilotService.ask(ws, content);
      const cr = res.botMsg.cards?.find((c) => c.kind === "creative");
      if (cr) {
        const latest = calendarService.creatives(ws)[0];
        if (latest) setPreview(latest);
        setTab("studio");
      }
      if (res.botMsg.cards?.some((c) => c.kind === "plan")) setTab("calendar");
    } finally {
      setBusy(false);
    }
  }

  const monthStart = startOfMonth(new Date());
  const gridStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const days = useMemo(() => Array.from({ length: 35 }, (_, i) => addDays(gridStart, i)), [gridStart]);

  return (
    <div className="flex h-[calc(100vh-7.5rem)] min-h-[560px] overflow-hidden rounded-2xl border bg-card">
      <section className="flex w-full flex-col border-r lg:w-[46%]">
        <header className="border-b px-4 py-3">
          <h1 className="font-display font-semibold">Copilot</h1>
          <p className="text-xs text-muted-foreground">Grounded in {db.workspaces.find((w) => w.id === ws)?.name ?? "your workspace"}'s live metrics</p>
        </header>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {messages.map((m) => (
            <div key={m.id} className={`max-w-[92%] rounded-2xl px-3 py-2 text-sm ${m.role === "user" ? "ml-auto bg-primary text-white" : "bg-muted"}`}>
              <p>{m.content}</p>
              {m.cards?.map((c, i) => (
                <div key={i} className="mt-2 rounded-lg border bg-card p-2 text-foreground">
                  <p className="text-xs font-semibold">{c.title}</p>
                  <p className="text-xs text-muted-foreground">{c.body}</p>
                  {c.href && (
                    <Link to={c.href} className="mt-1 inline-block text-xs text-primary">
                      Open profile
                    </Link>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="border-t p-3">
          <div className="mb-2 flex flex-wrap gap-1">
            {prompts.map((p) => (
              <button key={p} className="rounded-full border px-2 py-1 text-[11px] hover:bg-muted" onClick={() => send(p)}>
                {p}
              </button>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <Textarea className="min-h-[44px]" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about spend, creatives, hiring…" />
            <Button disabled={busy}>{busy ? "…" : "Send"}</Button>
          </form>
        </div>
      </section>
      <section className="hidden min-w-0 flex-1 flex-col lg:flex">
        <div className="flex items-center gap-2 border-b px-4 py-2">
          <Button size="sm" variant={tab === "studio" ? "default" : "ghost"} onClick={() => setTab("studio")}>
            Live studio
          </Button>
          <Button size="sm" variant={tab === "calendar" ? "default" : "ghost"} onClick={() => setTab("calendar")}>
            Content calendar
          </Button>
        </div>
        {tab === "studio" ? (
          <div className="grid flex-1 grid-cols-2 gap-4 overflow-y-auto p-4">
            <div>
              <p className="text-xs font-semibold uppercase text-muted-foreground">Phone preview</p>
              <div className="mx-auto mt-3 w-[220px] rounded-[2rem] border-4 border-zinc-900 bg-zinc-900 p-2 shadow-pop">
                <div className="overflow-hidden rounded-[1.4rem] bg-white">
                  <div className="flex items-center gap-2 px-3 py-2 text-xs">
                    <div className="h-6 w-6 rounded-full bg-primary" />
                    <span className="font-semibold">luminaskin</span>
                  </div>
                  {preview ? <CreativeArt hue={preview.hue} title={preview.headline} className="aspect-[4/5] rounded-none" /> : <div className="aspect-[4/5] bg-muted" />}
                  <div className="p-3 text-xs">
                    <p className="font-semibold">{preview?.headline ?? "Generate a creative"}</p>
                    <p className="mt-1 text-muted-foreground">{preview?.caption}</p>
                  </div>
                </div>
              </div>
              {preview && (
                <Button className="mt-4 w-full" onClick={() => setOpen(true)}>
                  Place on calendar
                </Button>
              )}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Generated</p>
              {creatives.map((c) => (
                <button key={c.id} onClick={() => setPreview(c)} className={`w-full overflow-hidden rounded-xl border text-left ${preview?.id === c.id ? "ring-2 ring-primary" : ""}`}>
                  <CreativeArt hue={c.hue} title={c.title} className="h-20 rounded-none" />
                  <p className="p-2 text-xs">{c.caption}</p>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4">
            <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted-foreground">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                <div key={d}>{d}</div>
              ))}
            </div>
            <div className="mt-1 grid grid-cols-7 gap-1">
              {days.map((d) => {
                const key = format(d, "yyyy-MM-dd");
                const dayItems = items.filter((i) => i.date === key);
                return (
                  <div key={key} className="min-h-24 rounded-lg border bg-background p-1">
                    <p className="text-[10px] text-muted-foreground">{format(d, "d")}</p>
                    {dayItems.map((i) => (
                      <div key={i.id} className="mt-1 truncate rounded bg-primary/10 px-1 text-[10px] text-primary-800">
                        {i.channel} · {i.title}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Schedule this post</DialogTitle>
          <div className="mt-3 space-y-3">
            <input type="date" className="h-10 w-full rounded-md border px-3 text-sm" value={sched.date} onChange={(e) => setSched({ ...sched, date: e.target.value })} />
            <input type="time" className="h-10 w-full rounded-md border px-3 text-sm" value={sched.time} onChange={(e) => setSched({ ...sched, time: e.target.value })} />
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
            <Button
              className="w-full"
              onClick={async () => {
                if (!preview) return;
                await calendarService.addItem({
                  workspaceId: ws,
                  date: sched.date,
                  time: sched.time,
                  channel: sched.channel,
                  kind: "organic",
                  title: preview.title,
                  caption: preview.caption,
                  status: "scheduled",
                  createdBy: user!.id,
                });
                toast.success("Scheduled");
                setOpen(false);
                setTab("calendar");
              }}
            >
              Schedule
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
