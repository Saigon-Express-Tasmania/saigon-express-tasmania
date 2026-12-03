import { NOINDEX_METADATA } from "@/lib/seo-metadata";

/** Private area: keep every page under this segment out of search results. */
export const metadata = NOINDEX_METADATA;

export default function CheckoutLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
