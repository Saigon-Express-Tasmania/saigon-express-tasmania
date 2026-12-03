import { createPage } from "@/lib/create-page";
import TermsOfService from "@/views/TermsOfService";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("termsOfService");

export default createPage(TermsOfService);
