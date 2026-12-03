import { absoluteUrl } from "@/lib/seo-metadata";
import { ORGANIZATION_REF, schemaLanguage } from "./shared";

type ServiceNodeInput = {
  /** Locale-less path of the service's landing page. */
  path: string;
  locale: string;
  name: string;
  /** What the service is, in search terms: "Catering", "Food wholesale". */
  serviceType: string;
  description: string;
  /** Who it is for, e.g. "Cafés, restaurants and retailers". */
  audience?: string;
};

/**
 * schema.org `Service` for a landing page that sells a service rather than a
 * product (catering, wholesale supply). It ties the service and the area it
 * covers ("catering hobart", "wholesale tasmania") to the organisation.
 */
export function buildServiceNode(input: ServiceNodeInput) {
  const url = absoluteUrl(input.path, input.locale);

  return {
    "@type": "Service",
    "@id": `${url}#service`,
    name: input.name,
    serviceType: input.serviceType,
    description: input.description,
    url,
    inLanguage: schemaLanguage(input.locale),
    provider: ORGANIZATION_REF,
    areaServed: [
      { "@type": "City", name: "Hobart" },
      { "@type": "State", name: "Tasmania" },
    ],
    ...(input.audience
      ? { audience: { "@type": "Audience", audienceType: input.audience } }
      : {}),
  };
}
