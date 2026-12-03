import { ChevronRight } from "lucide-react";
import Link from "@/components/link";
import { cn } from "@/lib/utils";

export type BreadcrumbLink = {
  label: string;
  /** Locale-less href; omit for the current page (last item). */
  href?: string;
};

type BreadcrumbsProps = {
  /** Accessible name of the nav landmark, e.g. "Breadcrumb". */
  label: string;
  items: BreadcrumbLink[];
  className?: string;
};

/** Visible breadcrumb trail; pair it with a matching `BreadcrumbList` JSON-LD. */
export default function Breadcrumbs({ label, items, className }: BreadcrumbsProps) {
  if (items.length === 0) return null;

  return (
    <nav aria-label={label} className={cn("text-sm text-brand-dark/60", className)}>
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <li key={`${item.label}-${index}`} className="flex items-center gap-1.5">
              {index > 0 ? (
                <ChevronRight aria-hidden="true" className="size-3.5 opacity-50" />
              ) : null}
              {item.href && !isLast ? (
                <Link
                  href={item.href}
                  className="transition-colors hover:text-brand-red"
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  aria-current={isLast ? "page" : undefined}
                  className={cn(isLast && "font-medium text-brand-dark")}
                >
                  {item.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
