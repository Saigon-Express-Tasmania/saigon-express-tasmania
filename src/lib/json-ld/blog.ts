import { absoluteUrl } from "@/lib/seo-metadata";
import type { BlogPost } from "@/types";
import { blogPostUrl } from "./article";
import { WEBSITE_ID, publisherNode, schemaLanguage } from "./shared";

/**
 * schema.org `CollectionPage` for /news: the page's list of articles as an
 * `ItemList` of their canonical URLs (Google's "summary page" form, which a
 * page of recipes can use for host carousels).
 */
export function buildBlogListNode(
  posts: BlogPost[],
  page: { name: string; description: string; locale: string },
) {
  const url = absoluteUrl("/news", page.locale);

  return {
    "@type": "CollectionPage",
    "@id": `${url}#webpage`,
    url,
    name: page.name,
    description: page.description,
    inLanguage: schemaLanguage(page.locale),
    isPartOf: { "@id": WEBSITE_ID },
    publisher: publisherNode(),
    mainEntity: {
      "@type": "ItemList",
      "@id": `${url}#articles`,
      numberOfItems: posts.length,
      itemListElement: posts.map((post, index) => ({
        "@type": "ListItem",
        position: index + 1,
        url: blogPostUrl(post.slug),
      })),
    },
  };
}
