"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Paperclip, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Avatar, Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { messageService, refreshState } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { when } from "@/lib/format";

export function MessagesView() {
  const { user } = useAuth();
  const db = useDb();
  const isOwner = user?.role === "owner";
  const ws = user?.workspaceId ?? "";

  const [active, setActive] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [sending, setSending] = useState(false);

  const [newOpen, setNewOpen] = useState(false);
  const [newForm, setNewForm] = useState({ userId: "", body: "" });
  const [creating, setCreating] = useState(false);

  const threads = useMemo(
    () => (user ? db.threads.filter((t) => t.participants.includes(user.id)) : []),
    [db, user],
  );

  const candidates = useMemo(() => {
    if (!user) return [] as Array<{ userId: string; label: string }>;
    if (user.role === "owner") {
      return db.freelancers
        .filter((f) => f.userId !== user.id)
        .map((f) => ({ userId: f.userId, label: `${f.name}${f.headline ? ` · ${f.headline}` : ""}` }));
    }
    return db.users
      .filter((u) => u.role === "owner" && u.id !== user.id)
      .map((u) => ({
        userId: u.id,
        label: `${u.name}${u.company ? ` · ${u.company}` : u.title ? ` · ${u.title}` : ""}`,
      }));
  }, [db.freelancers, db.users, user]);

  useEffect(() => {
    const id = window.setInterval(() => {
      refreshState().catch(() => undefined);
    }, 20000);
    return () => window.clearInterval(id);
  }, []);

  const activeSyncKey = `${threads.map((t) => t.id).join(",")}|${active ?? ""}`;
  const [prevActiveSyncKey, setPrevActiveSyncKey] = useState<string | null>(null);
  if (prevActiveSyncKey !== activeSyncKey) {
    setPrevActiveSyncKey(activeSyncKey);
    if (threads.length === 0) {
      if (active) setActive(null);
    } else if (!active || !threads.some((t) => t.id === active)) {
      setActive(threads[0].id);
    }
  }

  useEffect(() => {
    if (!active) return;
    messageService.markThreadRead(active).catch(() => undefined);
  }, [active]);

  if (!user || (isOwner && !ws)) return null;

  const activeThread = threads.find((t) => t.id === active) ?? null;
  const msgs = db.messages.filter((m) => m.threadId === active);
  const selectedParticipant = newForm.userId || candidates[0]?.userId || "";

  function otherUser(participants: string[]) {
    const other = participants.find((p) => p !== user!.id) ?? participants[0];
    return db.users.find((u) => u.id === other) ?? null;
  }

  function openNew() {
    setNewForm({ userId: candidates[0]?.userId ?? "", body: "" });
    setNewOpen(true);
  }

  function clearFile() {
    setFile(null);
    setFileInputKey((k) => k + 1);
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!active) return;
    const body = text.trim();
    if (!body && !file) return;
    setSending(true);
    try {
      if (file) await messageService.sendWithFile(active, body, file);
      else await messageService.send(active, body);
      setText("");
      clearFile();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function createThread(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedParticipant) {
      toast.error(isOwner ? "Pick a freelancer to message." : "Pick a workspace owner to message.");
      return;
    }
    setCreating(true);
    try {
      const res = await messageService.createThread(
        selectedParticipant,
        isOwner && ws ? ws : undefined,
        newForm.body.trim() || undefined,
      );
      setActive(res.thread.id);
      setNewOpen(false);
      setNewForm({ userId: "", body: "" });
      toast.success(res.created ? "Conversation started" : "Conversation opened");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="grid h-[calc(100vh-8rem)] min-h-[520px] overflow-hidden rounded-2xl border bg-card md:grid-cols-[280px_1fr]">
      <aside className="flex min-h-0 flex-col border-b md:border-b-0 md:border-r">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-3">
          <h1 className="font-display text-lg font-semibold">Messages</h1>
          <Button size="sm" variant="outline" onClick={openNew}>
            <Plus className="h-3.5 w-3.5" /> New
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto">
          {threads.map((t) => {
            const ou = otherUser(t.participants);
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActive(t.id)}
                className={`flex w-full items-center gap-2 border-b px-3 py-3 text-left text-sm transition-colors hover:bg-muted/60 ${
                  active === t.id ? "bg-muted" : ""
                }`}
              >
                <Avatar src={ou?.avatar ?? ""} alt={ou?.name ?? ""} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{ou?.name ?? "Workspace chat"}</span>
                  <span className="block truncate text-xs text-muted-foreground">{t.lastMessage || "No messages yet"}</span>
                </span>
                <span className="shrink-0 text-[10px] text-muted-foreground">{when(t.updatedAt)}</span>
              </button>
            );
          })}
          {threads.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground">No threads yet. Start one {isOwner ? "with a freelancer" : "with a client owner"}.</p>
          )}
        </div>
      </aside>

      <section className="flex min-h-0 flex-col">
        {activeThread ? (
          <>
            <header className="flex items-center gap-2 border-b px-4 py-3">
              <Avatar
                src={otherUser(activeThread.participants)?.avatar ?? ""}
                alt={otherUser(activeThread.participants)?.name ?? ""}
                className="h-8 w-8"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{otherUser(activeThread.participants)?.name ?? "Workspace chat"}</p>
                <p className="truncate text-xs text-muted-foreground">
                  Last activity {when(activeThread.updatedAt)}
                </p>
              </div>
            </header>
            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              {msgs.map((m) => (
                <div
                  key={m.id}
                  className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm ${
                    m.fromId === user.id ? "ml-auto bg-primary text-white" : "bg-muted"
                  }`}
                >
                  {m.attachmentPath && (
                    <a href={m.attachmentPath} target="_blank" rel="noreferrer" className="mb-1 block underline">
                      Attachment
                    </a>
                  )}
                  {m.body}
                </div>
              ))}
              {msgs.length === 0 && (
                <p className="py-8 text-center text-sm text-muted-foreground">No messages in this conversation yet.</p>
              )}
            </div>
            <form className="border-t p-3" onSubmit={send}>
              {file && (
                <div className="mb-2 flex items-center gap-2 rounded-md border bg-muted/40 px-2 py-1 text-xs">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <button
                    type="button"
                    aria-label="Remove attachment"
                    className="grid h-5 w-5 place-items-center rounded hover:bg-muted"
                    onClick={clearFile}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div className="flex gap-2">
                <label className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-md border hover:bg-muted">
                  <Paperclip className="h-4 w-4" />
                  <input
                    key={fileInputKey}
                    type="file"
                    className="hidden"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  />
                </label>
                <Input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Message"
                  aria-label="Message"
                />
                <Button type="submit" disabled={sending || (!text.trim() && !file)}>
                  {sending ? "Sending…" : "Send"}
                </Button>
              </div>
            </form>
          </>
        ) : (
          <div className="grid flex-1 place-items-center p-6 text-center">
            <div className="space-y-2">
              <p className="text-sm font-medium">No conversation selected</p>
              <p className="text-sm text-muted-foreground">
                Pick a thread on the left or start a new conversation with {isOwner ? "an approved freelancer" : "a client owner"}.
              </p>
              <Button size="sm" variant="outline" onClick={openNew}>
                <Plus className="h-3.5 w-3.5" /> New message
              </Button>
            </div>
          </div>
        )}
      </section>

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent>
          <DialogTitle>New message</DialogTitle>
          {candidates.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              {isOwner
                ? "No freelancers are available to message yet. Once someone joins Rawijli you can start a thread here."
                : "No workspace owners are available to message yet. Once you join a client workspace you can start a thread here."}
            </p>
          ) : (
            <form className="mt-4 space-y-3" onSubmit={createThread}>
              <div className="space-y-1">
                <Label>{isOwner ? "Freelancer" : "Workspace owner"}</Label>
                <Select
                  value={selectedParticipant}
                  onValueChange={(v) => setNewForm({ ...newForm, userId: v })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={isOwner ? "Pick a freelancer" : "Pick a workspace owner"} />
                  </SelectTrigger>
                  <SelectContent>
                    {candidates.map((c) => (
                      <SelectItem key={c.userId} value={c.userId}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Message (optional)</Label>
                <Textarea
                  className="min-h-[96px]"
                  value={newForm.body}
                  onChange={(e) => setNewForm({ ...newForm, body: e.target.value })}
                  placeholder="Say hello or share the brief…"
                />
              </div>
              <Button type="submit" className="w-full" disabled={creating || !selectedParticipant}>
                {creating ? "Starting…" : "Start conversation"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
