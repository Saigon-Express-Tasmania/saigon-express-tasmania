export type FaqCategoryMessages = {
  category: string;
  questions: { q: string; a: string }[];
};

/** schema.org `FAQPage` from the `FAQ.faqCategories` messages. */
export function buildFaqPageNode(
  categories: FaqCategoryMessages[],
  url: string,
  inLanguage: string,
) {
  const questions = categories.flatMap((category) => category.questions ?? []);
  if (questions.length === 0) return null;

  return {
    "@type": "FAQPage",
    "@id": `${url}#faq`,
    url,
    inLanguage,
    mainEntity: questions
      .filter((item) => item.q?.trim() && item.a?.trim())
      .map((item) => ({
        "@type": "Question",
        name: item.q.trim(),
        acceptedAnswer: {
          "@type": "Answer",
          text: item.a.trim(),
        },
      })),
  };
}
