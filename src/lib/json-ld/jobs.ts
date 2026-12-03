import { absoluteUrl } from "@/lib/seo-metadata";
import type { JobListing } from "@/types/JobListing";
import { publisherNode } from "./shared";

const EMPLOYMENT_TYPES: [RegExp, string][] = [
  [/full[\s-]*time/i, "FULL_TIME"],
  [/part[\s-]*time/i, "PART_TIME"],
  [/casual/i, "PART_TIME"],
  [/contract/i, "CONTRACTOR"],
  [/temp/i, "TEMPORARY"],
  [/intern/i, "INTERN"],
];

function employmentTypes(type: string): string[] {
  const matches = EMPLOYMENT_TYPES.filter(([pattern]) => pattern.test(type)).map(
    ([, value]) => value,
  );
  return Array.from(new Set(matches));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function htmlList(heading: string, items: string[]): string {
  const entries = items.map((item) => item.trim()).filter(Boolean);
  if (entries.length === 0) return "";
  return `<p><strong>${heading}</strong></p><ul>${entries
    .map((item) => `<li>${escapeHtml(item)}</li>`)
    .join("")}</ul>`;
}

/**
 * schema.org `JobPosting` for an open role. Returns `null` when a field
 * Google requires (title, description, date posted, location) is missing.
 */
export function buildJobPostingNode(job: JobListing, locale: string) {
  const title = job.title?.trim();
  const summary = job.summary?.trim();
  const location = job.location?.trim();
  if (!job.isActive || !title || !summary || !location || !job.createdAt) {
    return null;
  }

  const types = employmentTypes(job.type ?? "");
  const description = [
    `<p>${escapeHtml(summary)}</p>`,
    htmlList("Responsibilities", job.responsibilities),
    htmlList("Requirements", job.requirements),
    htmlList("Perks", job.perks),
  ].join("");

  return {
    "@type": "JobPosting",
    title,
    description,
    identifier: {
      "@type": "PropertyValue",
      name: publisherNode().name,
      value: String(job.id),
    },
    datePosted: job.createdAt,
    ...(types.length > 0 ? { employmentType: types } : {}),
    hiringOrganization: publisherNode(),
    jobLocation: {
      "@type": "Place",
      address: {
        "@type": "PostalAddress",
        addressLocality: location,
        addressRegion: "TAS",
        addressCountry: "AU",
      },
    },
    directApply: true,
    url: absoluteUrl("/careers", locale, `?job=${job.id}`),
  };
}
