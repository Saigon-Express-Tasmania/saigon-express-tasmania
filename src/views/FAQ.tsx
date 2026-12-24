"use client";

import { useEffect, useState } from "react";
import Link from "@/components/link";
import { useTranslations } from "next-intl";
import {
  ChevronDown,
  ChevronUp,
  MessageCircle,
  Phone,
  Mail,
  MapPin,
  Send,
  CheckCircle2,
  Clock,
} from "lucide-react";
import {
  FEEDBACK_COOLDOWN_MS,
  formatCooldownRemaining,
  getFeedbackCooldownEnd,
  recordFeedbackSubmit,
} from "@/lib/feedback-rate-limit";
import { interpolateContactText } from "@/lib/site-setting-text";
import { useSiteSetting } from "@/contexts/SiteContentContext";
import { useFormattedContactPhone } from "@/hooks/useFormattedContactPhone";

interface QuestionItem {
  q: string;
  a: string;
}

interface FaqCategoryItem {
  category: string;
  icon: string;
  questions: QuestionItem[];
}

function AccordionItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-brand-dark/10 last:border-0">
      <button
        className="w-full flex items-start justify-between gap-4 py-5 text-left group"
        onClick={() => setOpen(!open)}
      >
        <span className="font-medium text-brand-dark group-hover:text-brand-red transition-colors leading-snug">
          {q}
        </span>
        <span className="mt-0.5 shrink-0 text-stone-400 group-hover:text-brand-red transition-colors">
          {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </span>
      </button>
      {open && (
        <div className="pb-5 pr-8 text-brand-dark/70 leading-relaxed text-sm">
          {a}
        </div>
      )}
    </div>
  );
}

export default function FAQ() {
  const t = useTranslations("FAQ");
  const contactEmail = useSiteSetting("contact_us_email")?.trim();
  const contactPhone = useFormattedContactPhone();
  const contactPhoneRaw = useSiteSetting("contact_us_phone_number");
  const [activeCategory, setActiveCategory] = useState<string | null>(null);

  // Directly call the fully typed raw configuration arrays from active dictionary files
  const faqCategories: FaqCategoryItem[] = t.raw("faqCategories");

  const filtered = activeCategory
    ? faqCategories.filter((c) => c.category === activeCategory)
    : faqCategories;

  return (
    <div className="min-h-screen bg-brand-cream font-sans">
      {/* Hero */}
      <div className="relative overflow-hidden bg-brand-plum text-white py-16 md:py-20 px-4">
        <div className="tile-pattern text-brand-gold" />
        <div className="pointer-events-none absolute -left-24 -top-24 h-80 w-80 rounded-full bg-brand-red/40 blur-3xl" />
        <div className="relative max-w-3xl mx-auto text-center">
          <span className="hero-eyebrow mx-auto mb-6">{t("hero.badge")}</span>
          <h1 className="font-serif text-4xl md:text-5xl lg:text-6xl mb-4">
            {t("hero.title")}
          </h1>
          <p className="text-white/80 text-lg leading-relaxed">
            {t("hero.description")}
          </p>
        </div>
      </div>

      {/* Category Filter */}
      <div className="bg-white border-b border-brand-dark/8 sticky top-16 z-40">
        <div className="max-w-5xl mx-auto px-4 py-3 flex gap-2 overflow-x-auto scrollbar-hide">
          <button
            onClick={() => setActiveCategory(null)}
            className={`shrink-0 px-4 py-2 rounded-full text-sm font-medium transition-colors ${
              activeCategory === null
                ? "bg-brand-red text-white"
                : "bg-brand-sand/70 text-brand-dark/70 hover:bg-brand-sand"
            }`}
          >
            {t("allTopics")}
          </button>
          {faqCategories.map((c) => (
            <button
              key={c.category}
              onClick={() =>
                setActiveCategory(
                  activeCategory === c.category ? null : c.category,
                )
              }
              className={`shrink-0 px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                activeCategory === c.category
                  ? "bg-brand-red text-white"
                  : "bg-brand-sand/70 text-brand-dark/70 hover:bg-brand-sand"
              }`}
            >
              {c.icon} {c.category}
            </button>
          ))}
        </div>
      </div>

      {/* FAQ Sections */}
      <div className="max-w-3xl mx-auto px-4 py-16 space-y-12">
        {filtered.map((cat) => (
          <div key={cat.category}>
            <div className="flex items-center gap-3 mb-6">
              <span className="text-2xl">{cat.icon}</span>
              <h2 className="font-serif text-2xl font-bold text-brand-dark">
                {cat.category}
              </h2>
            </div>
            <div className="bg-white rounded-2xl shadow-sm border border-brand-dark/8 px-6">
              {cat.questions.map((item) => (
                <AccordionItem
                  key={item.q}
                  q={item.q}
                  a={interpolateContactText(item.a, {
                    email: contactEmail,
                    phone: contactPhoneRaw,
                  })}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Submit a Question form */}
      <SubmitQuestionForm />

      {/* Still need help CTA */}
      <div className="relative overflow-hidden bg-brand-green-deep text-white py-16 md:py-20 px-4">
        <div className="tile-pattern text-brand-lime" />
        <div className="relative max-w-3xl mx-auto text-center">
          <h2 className="font-serif text-3xl md:text-4xl mb-4">
            {t("stillHelp.title")}
          </h2>
          <p className="text-white/75 mb-8 leading-relaxed">
            {t("stillHelp.description")}
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            {contactPhone ? (
              <a
                href={contactPhone.telHref}
                className="flex items-center gap-2 bg-brand-red hover:bg-brand-red-deep text-white font-semibold px-6 py-3 rounded-full transition-colors"
              >
                <Phone size={16} />
                {contactPhone.display}
              </a>
            ) : null}
            {contactEmail ? (
              <a
                href={`mailto:${contactEmail}`}
                className="flex items-center gap-2 bg-white/10 hover:bg-white/20 text-white font-semibold px-6 py-3 rounded-full transition-colors"
              >
                <Mail size={16} />
                {contactEmail}
              </a>
            ) : null}
            <Link href="/stores">
              <button className="flex items-center gap-2 bg-brand-amber hover:bg-brand-gold text-brand-dark font-bold px-6 py-3 rounded-full transition-colors">
                <MapPin size={16} />
                {t("stillHelp.btnFindStore")}
              </button>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function useFeedbackCooldown() {
  const [cooldownEnd, setCooldownEnd] = useState<number | null>(() =>
    getFeedbackCooldownEnd(),
  );
  const [remainingMs, setRemainingMs] = useState(0);

  useEffect(() => {
    const end = cooldownEnd ?? getFeedbackCooldownEnd();
    if (!end) {
      setRemainingMs(0);
      return;
    }

    const tick = () => {
      const ms = end - Date.now();
      if (ms <= 0) {
        setCooldownEnd(null);
        setRemainingMs(0);
        return;
      }
      setRemainingMs(ms);
    };

    tick();
    const intervalId = window.setInterval(tick, 1000);
    return () => window.clearInterval(intervalId);
  }, [cooldownEnd]);

  const startCooldown = () => {
    recordFeedbackSubmit();
    setCooldownEnd(Date.now() + FEEDBACK_COOLDOWN_MS);
  };

  return {
    isCoolingDown: remainingMs > 0,
    remainingMs,
    startCooldown,
  };
}

function SubmitQuestionForm() {
  const t = useTranslations("FAQ");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [question, setQuestion] = useState("");
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const { isCoolingDown, remainingMs, startCooldown } = useFeedbackCooldown();

  useEffect(() => {
    if (!isCoolingDown && justSubmitted) {
      setJustSubmitted(false);
    }
  }, [isCoolingDown, justSubmitted]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCoolingDown) return;

    if (question.trim().length < 10) {
      setFormError(t("errors.length"));
      return;
    }

    setFormError("");
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim() || undefined,
          question: question.trim(),
          source: "faq",
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;

      if (!response.ok) {
        if (response.status === 429 || payload?.error === "rate_limited") {
          startCooldown();
          setFormError(t("errors.rateLimit"));
          return;
        }
        throw new Error(payload?.error ?? "submit_failed");
      }

      setName("");
      setEmail("");
      setQuestion("");
      setFormError("");
      setJustSubmitted(true);
      startCooldown();
    } catch {
      setFormError(t("errors.fallback"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="bg-brand-cream py-16 px-4 border-t border-brand-dark/10">
      <div className="max-w-2xl mx-auto">
        <div className="text-center mb-10">
          <div className="inline-flex items-center justify-center w-12 h-12 bg-brand-blush rounded-full mb-4">
            <MessageCircle className="text-brand-red" size={22} />
          </div>
          <h2 className="font-serif text-3xl font-bold text-brand-dark mb-3">
            {t("form.title")}
          </h2>
          <p className="text-brand-dark/60 leading-relaxed">{t("form.subtitle")}</p>
        </div>

        {isCoolingDown ? (
          <div className="bg-white border border-brand-dark/10 rounded-2xl p-8 text-center shadow-sm">
            {justSubmitted ? (
              <>
                <CheckCircle2 className="mx-auto text-green-600 mb-3" size={40} />
                <h3 className="font-semibold text-xl text-brand-dark mb-2">
                  {t("form.successTitle")}
                </h3>
                <p className="text-brand-dark/60 mb-6">{t("form.successText")}</p>
              </>
            ) : (
              <>
                <Clock className="mx-auto text-stone-400 mb-3" size={40} />
                <h3 className="font-semibold text-xl text-brand-dark mb-2">
                  {t("form.cooldownTitle")}
                </h3>
              </>
            )}
            <p className="text-brand-dark/60 text-sm">
              {t("form.cooldownText", {
                time: formatCooldownRemaining(remainingMs),
              })}
            </p>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="bg-white border border-brand-dark/10 rounded-2xl p-8 shadow-sm space-y-5"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label className="block text-sm font-semibold text-brand-dark/80 mb-1.5">
                  {t("form.labelName")}
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={128}
                  placeholder={t("form.placeholderName")}
                  className="w-full border border-brand-dark/15 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent transition bg-white"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-brand-dark/80 mb-1.5">
                  {t("form.labelEmail")}
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  maxLength={320}
                  placeholder={t("form.placeholderEmail")}
                  className="w-full border border-brand-dark/15 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent transition bg-white"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-semibold text-brand-dark/80 mb-1.5">
                {t("form.labelQuestion")}
              </label>
              <textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                required
                minLength={10}
                maxLength={1000}
                rows={4}
                placeholder={t("form.placeholderQuestion")}
                className="w-full border border-brand-dark/15 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent transition resize-none bg-white"
              />
              <p className="text-xs text-stone-400 mt-1 text-right">
                {question.length}/1000
              </p>
            </div>
            {formError && (
              <p className="text-sm text-brand-red bg-brand-blush border border-brand-red/25 rounded-lg px-4 py-2">
                {formError}
              </p>
            )}
            <button
              type="submit"
              disabled={isSubmitting || !name.trim() || !question.trim()}
              className="w-full flex items-center justify-center gap-2 bg-brand-red hover:bg-brand-red-deep disabled:bg-stone-300 disabled:cursor-not-allowed text-white font-semibold py-3.5 rounded-xl transition-colors text-sm"
            >
              {isSubmitting ? (
                <span className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent" />
              ) : (
                <Send size={15} />
              )}
              {isSubmitting ? t("form.btnSending") : t("form.btnSubmit")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
