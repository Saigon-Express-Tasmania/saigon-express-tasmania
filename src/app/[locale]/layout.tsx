import "../globals.css";
import { Suspense } from "react";
import type { Metadata } from "next";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { displaySerif, dmSans, notoSans } from "@/app/fonts";
import MarketingTags from "@/components/MarketingTags";
import NavigationProgress from "@/components/NavigationProgress";
import SiteChromeProvidersLoader from "@/components/SiteChromeProvidersLoader";
import VisitAttribution from "@/components/VisitAttribution";
import { DEFAULT_TIME_ZONE } from "@/config/localize";
import { sharedClientMessages } from "@/i18n/client-messages";
import { routing } from "@/i18n/routing";
import { siteMetadata } from "@/lib/seo-metadata";

type LocaleLayoutProps = {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: Pick<LocaleLayoutProps, "params">): Promise<Metadata> {
  const { locale } = await params;
  return siteMetadata(hasLocale(routing.locales, locale) ? locale : routing.defaultLocale);
}

/**
 * Root layout. It lives under `[locale]` so the server-rendered `<html lang>`
 * matches the page language and only that locale's messages reach the client.
 */
export default async function LocaleLayout({
  children,
  params,
}: LocaleLayoutProps) {
  const { locale } = await params;

  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }

  setRequestLocale(locale);
  // Page-specific copy is added by each page: see i18n/client-messages.ts.
  const messages = sharedClientMessages(await getMessages());

  return (
    <html
      lang={locale}
      className={`${dmSans.variable} ${displaySerif.variable} ${notoSans.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full bg-background text-foreground">
        <MarketingTags />
        <VisitAttribution />
        <Suspense fallback={null}>
          <NavigationProgress />
        </Suspense>
        <NextIntlClientProvider
          locale={locale}
          messages={messages}
          timeZone={DEFAULT_TIME_ZONE}
        >
          {/* Awaited inline (both reads are cached). A Suspense fallback that
              also rendered `children` put the whole page in the HTML twice. */}
          <SiteChromeProvidersLoader>{children}</SiteChromeProvidersLoader>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
