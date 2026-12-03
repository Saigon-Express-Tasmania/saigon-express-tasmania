import { createPage } from "@/lib/create-page";
import PrivacyPolicy from "@/views/PrivacyPolicy";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("privacyPolicy");

export default createPage(PrivacyPolicy);
