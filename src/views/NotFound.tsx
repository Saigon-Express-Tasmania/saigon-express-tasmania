"use client";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle, Home } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";

export default function NotFound() {
  const t = useTranslations("NotFound");
  const router = useRouter();

  const handleGoHome = () => {
    router.push("/");
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-brand-glow bg-brand-cream">
      <Card className="w-full max-w-lg mx-4 rounded-3xl border border-brand-dark/8 bg-white shadow-[0_30px_60px_-30px_rgba(74,22,56,0.45)]">
        <CardContent className="pt-8 pb-8 text-center">
          <div className="flex justify-center mb-6">
            <div className="relative">
              <div className="absolute inset-0 bg-brand-blush rounded-full animate-pulse" />
              <AlertCircle className="relative h-16 w-16 text-brand-red" />
            </div>
          </div>

          <h1 className="font-serif text-6xl text-brand-red mb-2">
            {t("code")}
          </h1>

          <h2 className="font-serif text-2xl text-brand-dark mb-4">
            {t("heading")}
          </h2>

          <p className="text-brand-dark/70 mb-8 leading-relaxed">{t("body")}</p>

          <div
            id="not-found-button-group"
            className="flex flex-col sm:flex-row gap-3 justify-center"
          >
            <Button
              onClick={handleGoHome}
              className="btn-red h-auto"
            >
              <Home className="w-4 h-4 mr-2" />
              {t("goHome")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
