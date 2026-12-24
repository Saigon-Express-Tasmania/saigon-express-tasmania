import type { ReactNode } from "react";
import { getMessages } from "next-intl/server";
import PageMessagesProvider from "@/components/PageMessagesProvider";
import {
  pickPageMessages,
  type PageMessageNamespace,
} from "@/i18n/client-messages";

type PageMessagesProps = {
  locale: string;
  /** Namespaces from `PAGE_MESSAGE_NAMESPACES` that this page's view reads. */
  namespaces: readonly PageMessageNamespace[];
  children: ReactNode;
};

/**
 * Gives the client components of one page their own translations, on top of
 * the shared ones from the root layout. See `src/i18n/client-messages.ts`.
 */
export default async function PageMessages({
  locale,
  namespaces,
  children,
}: PageMessagesProps) {
  const messages = await getMessages({ locale });

  return (
    <PageMessagesProvider messages={pickPageMessages(messages, namespaces)}>
      {children}
    </PageMessagesProvider>
  );
}
