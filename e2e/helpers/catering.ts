import { loadEnvConfig } from "@next/env";
import { createClient } from "@supabase/supabase-js";

loadEnvConfig(process.cwd(), true);

export type CateringProduct = { id: number; name: string; unit_price: string | null };

/** A catering item with a fixed price, as e2e/orders/catering-order.spec.ts picks it. */
export async function paidCateringItem(): Promise<CateringProduct | undefined> {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    { auth: { persistSession: false } },
  );
  const { data, error } = await supabase
    .from("products")
    .select("id, name, unit_price")
    .eq("product_type", "catering")
    .eq("is_available", true)
    .eq("is_published", true)
    .order("sort_order")
    .order("id");
  if (error) throw new Error(error.message);
  return ((data ?? []) as CateringProduct[]).find((item) => Boolean(item.unit_price?.trim()));
}
