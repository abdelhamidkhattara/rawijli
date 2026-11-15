import { useEffect, useState } from "react";
import { Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/misc";
import { messageService, refreshState } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";

export function MessagesPage() {
  const { user } = useAuth();
  const db = useDb();
  const threads = db.threads.filter((t) => t.participants.includes(user!.id));
  const [active, setActive] = useState(threads[0]?.id);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const msgs = db.messages.filter((m) => m.threadId === active);

  useEffect(() => {
    const id = window.setInterval(() => {
      refreshState().catch(() => undefined);
    }, 20000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!active && threads[0]) setActive(threads[0].id);
  }, [threads, active]);

  function send() {
    const body = text.trim();
    if (!body && !file) return;
    const doSend = file ? messageService.sendWithFile(active, body, file) : messageService.send(active, body);
    doSend
      .then(() => {
        setText("");
        setFile(null);
      })
      .catch((err) => console.error(err));
  }

  return (
    <div className="grid h-[calc(100vh-8rem)] overflow-hidden rounded-2xl border bg-card md:grid-cols-[240px_1fr]">
      <aside className="border-r">
        {threads.map((t) => {
          const other = t.participants.find((p) => p !== user!.id)!;
          const ou = db.users.find((u) => u.id === other);
          return (
            <button
              key={t.id}
              onClick={() => setActive(t.id)}
              className={`flex w-full items-center gap-2 border-b px-3 py-3 text-left text-sm ${active === t.id ? "bg-muted" : ""}`}
            >
              <Avatar src={ou?.avatar ?? ""} alt={ou?.name ?? ""} />
              <span className="min-w-0">
                <span className="block truncate font-medium">{ou?.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{t.lastMessage}</span>
              </span>
            </button>
          );
        })}
        {threads.length === 0 && <p className="p-4 text-sm text-muted-foreground">No threads yet.</p>}
      </aside>
      <section className="flex flex-col">
        <div className="flex-1 space-y-2 overflow-y-auto p-4">
          {msgs.map((m) => (
            <div key={m.id} className={`max-w-[70%] rounded-2xl px-3 py-2 text-sm ${m.fromId === user!.id ? "ml-auto bg-primary text-white" : "bg-muted"}`}>
              {m.attachmentPath && (
                <a href={m.attachmentPath} target="_blank" rel="noreferrer" className="mb-1 block underline">
                  Attachment
                </a>
              )}
              {m.body}
            </div>
          ))}
        </div>
        {active && (
          <form
            className="flex gap-2 border-t p-3"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <label className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-md border hover:bg-muted">
              <Paperclip className="h-4 w-4" />
              <input type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message" />
            <Button disabled={!text.trim() && !file}>Send</Button>
          </form>
        )}
      </section>
    </div>
  );
}
