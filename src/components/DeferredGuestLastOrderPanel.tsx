"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { useGuestCateringOrder } from "@/contexts/GuestCateringOrderContext";

const CateringGuestLastOrderPanel = dynamic(
  () => import("@/components/CateringGuestLastOrderPanel"),
);

/**
 * The guest's "last order" side panel shows nothing until it is opened, so its
 * code (and the animation library it uses) is only downloaded on first open
 * instead of on every page. Once loaded it stays mounted, so closing it still
 * plays its slide-out.
 */
export default function DeferredGuestLastOrderPanel() {
  const { lastOrderOpen } = useGuestCateringOrder();
  const [wasOpened, setWasOpened] = useState(false);

  // Remembered during render (not in an effect) the first time it opens.
  if (lastOrderOpen && !wasOpened) setWasOpened(true);

  return wasOpened || lastOrderOpen ? <CateringGuestLastOrderPanel /> : null;
}
