import { createPage } from "@/lib/create-page";
import { staticPageMetadata } from "@/lib/seo-metadata";
import FranchisePage from "@/views/FranchisePage";

export const generateMetadata = staticPageMetadata("franchise");

export default createPage(FranchisePage, { messages: ["Franchise"] });

