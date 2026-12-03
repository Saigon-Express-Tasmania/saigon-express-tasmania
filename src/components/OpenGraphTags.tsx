type OpenGraphTagsProps = {
  /** `property` → `content`; empty values are skipped. */
  tags: Record<string, string | number | null | undefined>;
};

/**
 * Open Graph tags the Next.js Metadata API has no field for — Facebook's
 * `product:*` (catalogue and dynamic ads), `place:*` and `business:*` tags.
 * They need `property=`, which `metadata.other` cannot emit (it writes
 * `name=`). React moves `<meta>` elements rendered here into `<head>`.
 */
export default function OpenGraphTags({ tags }: OpenGraphTagsProps) {
  return (
    <>
      {Object.entries(tags).map(([property, content]) =>
        content == null || content === "" ? null : (
          <meta key={property} property={property} content={String(content)} />
        ),
      )}
    </>
  );
}
