"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/link";
import { Button } from "@/components/ui/button";

type ErrorPageProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function LocaleError({ error, reset }: ErrorPageProps) {
  const t = useTranslations("ErrorPage");

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] w-full items-center justify-center px-4 py-16">
      <div className="w-full max-w-lg text-center">
        <h1 className="mb-3 text-3xl font-bold text-slate-900">
          {t("heading")}
        </h1>
        <p className="mb-8 leading-relaxed text-slate-600">{t("body")}</p>
        <div className="flex flex-col justify-center gap-3 sm:flex-row">
          <Button onClick={reset}>{t("retry")}</Button>
          <Button asChild variant="outline">
            <Link href="/">{t("goHome")}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
