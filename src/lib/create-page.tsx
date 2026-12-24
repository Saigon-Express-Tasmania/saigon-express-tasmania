import type { ComponentType } from "react";
import PageMessages from "@/components/PageMessages";
import type { PageMessageNamespace } from "@/i18n/client-messages";

type PageProps = {
  params: Promise<{ locale: string }>;
};

type CreatePageOptions = {
  /** Page namespaces the view reads with `useTranslations` (see i18n/client-messages.ts). */
  messages?: readonly PageMessageNamespace[];
};

export function createPage(
  Component: ComponentType,
  { messages }: CreatePageOptions = {},
) {
  if (!messages?.length) {
    return function Page() {
      return <Component />;
    };
  }

  return async function Page({ params }: PageProps) {
    const { locale } = await params;
    return (
      <PageMessages locale={locale} namespaces={messages}>
        <Component />
      </PageMessages>
    );
  };
}
