"use client";

import { useMemo, type ReactNode } from "react";
import {
  NextIntlClientProvider,
  useLocale,
  useMessages,
  type AbstractIntlMessages,
} from "next-intl";

type PageMessagesProviderProps = {
  messages: AbstractIntlMessages;
  children: ReactNode;
};

/**
 * Adds a page's messages to the ones already provided by the root layout.
 * A nested provider replaces the messages of its parent, so the two sets are
 * merged here; the time zone and formats are inherited.
 */
export default function PageMessagesProvider({
  messages,
  children,
}: PageMessagesProviderProps) {
  const locale = useLocale();
  const shared = useMessages();
  const merged = useMemo(
    () => ({ ...shared, ...messages }),
    [shared, messages],
  );

  return (
    <NextIntlClientProvider locale={locale} messages={merged}>
      {children}
    </NextIntlClientProvider>
  );
}
