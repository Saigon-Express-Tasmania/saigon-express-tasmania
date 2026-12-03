type JsonLdProps = {
  /** A schema.org object (or `@graph`); `null` renders nothing. */
  data: object | null | undefined;
};

/** Server-rendered `<script type="application/ld+json">` for structured data. */
export default function JsonLd({ data }: JsonLdProps) {
  if (!data) return null;

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{
        // Escape `<` so content can never close the script element.
        __html: JSON.stringify(data).replace(/</g, "\\u003c"),
      }}
    />
  );
}
