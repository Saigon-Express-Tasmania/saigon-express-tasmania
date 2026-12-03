import { ChevronLeft, ChevronRight } from "lucide-react";
import { softLinkClick } from "@/lib/soft-link-click";
import { cn } from "@/lib/utils";

type ProductCatalogPaginationProps = {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  /**
   * URL of a page. When provided, pages render as real links so crawlers can
   * reach page 2+; a plain click still calls `onPageChange`.
   */
  getPageHref?: (page: number) => string | null;
  className?: string;
  disabled?: boolean;
};

export default function ProductCatalogPagination({
  page,
  totalPages,
  onPageChange,
  getPageHref,
  className,
  disabled = false,
}: ProductCatalogPaginationProps) {
  if (totalPages <= 1) return null;

  const hrefFor = (target: number) =>
    disabled || target < 1 || target > totalPages
      ? null
      : (getPageHref?.(target) ?? null);
  const arrowClass =
    "flex h-8 w-8 items-center justify-center rounded-md border border-gray-300 bg-gray-50 text-gray-500 transition-colors hover:border-gray-400 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-40";
  const prevHref = hrefFor(page - 1);
  const nextHref = hrefFor(page + 1);

  const pages: (number | "ellipsis")[] = [];
  for (let i = 1; i <= totalPages; i += 1) {
    if (i === 1 || i === totalPages || Math.abs(i - page) <= 1) {
      pages.push(i);
    } else if (pages[pages.length - 1] !== "ellipsis") {
      pages.push("ellipsis");
    }
  }

  return (
    <div
      className={cn(
        "mt-8 flex items-center justify-center gap-2",
        className,
      )}
    >
      {prevHref ? (
        <a
          href={prevHref}
          rel="prev"
          onClick={softLinkClick(() => onPageChange(page - 1))}
          className={arrowClass}
          aria-label="Previous page"
        >
          <ChevronLeft className="h-4 w-4" />
        </a>
      ) : (
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={disabled || page <= 1}
          className={arrowClass}
          aria-label="Previous page"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      )}
      {pages.map((item, index) =>
        item === "ellipsis" ? (
          <span
            key={`ellipsis-${index}`}
            className="px-1 text-sm text-gray-400"
          >
            …
          </span>
        ) : (
          <PageNumber
            key={item}
            pageNumber={item}
            current={item === page}
            href={hrefFor(item)}
            disabled={disabled}
            onSelect={() => onPageChange(item)}
          />
        ),
      )}
      {nextHref ? (
        <a
          href={nextHref}
          rel="next"
          onClick={softLinkClick(() => onPageChange(page + 1))}
          className={arrowClass}
          aria-label="Next page"
        >
          <ChevronRight className="h-4 w-4" />
        </a>
      ) : (
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={disabled || page >= totalPages}
          className={arrowClass}
          aria-label="Next page"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

type PageNumberProps = {
  pageNumber: number;
  current: boolean;
  href: string | null;
  disabled: boolean;
  onSelect: () => void;
};

function PageNumber({
  pageNumber,
  current,
  href,
  disabled,
  onSelect,
}: PageNumberProps) {
  const className = cn(
    "flex h-8 min-w-8 items-center justify-center rounded-md border px-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40",
    current
      ? "border-brand-red bg-brand-red text-white"
      : "border-gray-300 bg-gray-50 text-gray-500 hover:border-gray-400 hover:text-gray-900",
  );

  if (href) {
    return (
      <a
        href={href}
        aria-current={current ? "page" : undefined}
        onClick={softLinkClick(onSelect)}
        className={className}
      >
        {pageNumber}
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      className={className}
    >
      {pageNumber}
    </button>
  );
}
