import "server-only";

import type { PaginationMeta } from "@/shared/types/domain";

export function parsePagination(
  searchParams: URLSearchParams,
  options: { defaultPerPage?: number; maxPerPage?: number } = {},
) {
  const defaultPerPage = options.defaultPerPage ?? 10;
  const maxPerPage = options.maxPerPage ?? 100;
  const rawPage = Number(searchParams.get("page") ?? "1");
  const rawPerPage = Number(searchParams.get("perPage") ?? String(defaultPerPage));
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const perPage = Number.isFinite(rawPerPage)
    ? Math.min(Math.max(Math.floor(rawPerPage), 1), maxPerPage)
    : defaultPerPage;
  return { page, perPage, offset: (page - 1) * perPage };
}

export function paginationMeta(total: number, page: number, perPage: number): PaginationMeta {
  return {
    page,
    perPage,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / perPage),
  };
}

export function searchTerm(searchParams: URLSearchParams, key = "q") {
  return (searchParams.get(key) ?? "").trim().slice(0, 120);
}
