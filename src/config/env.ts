const DEFAULT_APP_URL = "http://localhost:3000";
const DEFAULT_SUPABASE_STORAGE_BUCKET_FOR_CUSTOMER = "saigon-express-tasmania-customers";

export const ENV = {
  appUrl: process.env.APP_URL || DEFAULT_APP_URL,
  cacheRevalidateSecret: process.env.CACHE_REVALIDATE_SECRET || "",
  gaMeasurementId: process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? "",
  /** Google Ads account tag, e.g. "AW-123456789". */
  googleAdsId: process.env.NEXT_PUBLIC_GOOGLE_ADS_ID ?? "",
  /** Conversion labels from Google Ads → Goals → Conversions (the part after "/"). */
  googleAdsPurchaseLabel: process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL ?? "",
  googleAdsLeadLabel: process.env.NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL ?? "",
  /** Meta (Facebook / Instagram) Pixel ID: digits only. */
  metaPixelId: process.env.NEXT_PUBLIC_META_PIXEL_ID ?? "",
  supabaseStorageBucketForCustomer: process.env.NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET_FOR_CUSTOMER || DEFAULT_SUPABASE_STORAGE_BUCKET_FOR_CUSTOMER,
  useUnpublishedProducts: process.env.USE_UNPUBLISHED_PRODUCTS === "true",
};
