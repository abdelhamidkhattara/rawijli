"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PaginationMeta } from "@/shared/types/domain";

export function Pagination({
  meta,
  onPage,
  className,
}: {
  meta: PaginationMeta | null | undefined;
  onPage: (page: number) => void;
  className?: string;
}) {
  if (!meta || meta.total === 0) return null;
  const totalPages = Math.max(1, meta.totalPages);
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground", className)}>
      <span>
        Page {meta.page} of {totalPages} · {meta.total} total
      </span>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="outline" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}>
          <ChevronLeft className="h-3.5 w-3.5" /> Prev
        </Button>
        <Button size="sm" variant="outline" disabled={meta.page >= totalPages} onClick={() => onPage(meta.page + 1)}>
          Next <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
