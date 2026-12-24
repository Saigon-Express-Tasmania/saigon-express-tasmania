import { createPage } from "@/lib/create-page";
import OurStory from "@/views/OurStory";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("ourStory");

export default createPage(OurStory, { messages: ["OurStory"] });

