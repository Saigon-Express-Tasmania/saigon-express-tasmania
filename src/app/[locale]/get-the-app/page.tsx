import { createPage } from "@/lib/create-page";
import GetTheApp from "@/views/GetTheApp";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("getTheApp");

export default createPage(GetTheApp, { messages: ["GetTheApp"] });

