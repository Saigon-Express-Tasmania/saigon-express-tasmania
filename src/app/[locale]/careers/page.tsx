import JsonLd from "@/components/JsonLd";
import PageMessages from "@/components/PageMessages";
import { buildJobPostingNode } from "@/lib/json-ld/jobs";
import { schemaGraph } from "@/lib/json-ld/shared";
import { staticPageMetadata } from "@/lib/seo-metadata";
import { getJobListings } from "@/lib/supabase/job-listings";
import Careers from "@/views/Careers";

export const generateMetadata = staticPageMetadata("careers");

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function LocaleCareersPage({ params }: PageProps) {
  const [{ locale }, jobs] = await Promise.all([params, getJobListings()]);
  const jobPostings = jobs
    .map((job) => buildJobPostingNode(job, locale))
    .filter((node) => node !== null);

  return (
    <>
      <JsonLd data={jobPostings.length > 0 ? schemaGraph(...jobPostings) : null} />
      <PageMessages locale={locale} namespaces={["Careers", "Jobs"]}>
        <Careers jobs={jobs} />
      </PageMessages>
    </>
  );
}
