"use client";

import { useEffect } from "react";
import {
  trackViewItem,
  type AnalyticsChannel,
  type AnalyticsItem,
} from "@/lib/analytics";

type TrackViewItemProps = AnalyticsItem & {
  channel: AnalyticsChannel;
};

/**
 * Reports a product page view (`view_item` / `ViewContent`) so ad platforms
 * can build "viewed this dish" audiences. Renders nothing.
 */
export default function TrackViewItem({
  id,
  name,
  category,
  price,
  channel,
}: TrackViewItemProps) {
  useEffect(() => {
    trackViewItem({ id, name, category, price }, channel);
  }, [id, name, category, price, channel]);

  return null;
}
