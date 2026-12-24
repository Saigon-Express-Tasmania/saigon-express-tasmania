import PageMessages from "@/components/PageMessages";
import CheckoutSuccess from "@/views/CheckoutSuccess";

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ orderId?: string; sessionId?: string }>;
};

export default async function LocaleCheckoutSuccessPage({
  params,
  searchParams,
}: PageProps) {
  const [{ locale }, query] = await Promise.all([params, searchParams]);
  const orderId = query.orderId ? parseInt(query.orderId, 10) : null;
  const sessionId = query.sessionId?.trim() || null;

  return (
    <PageMessages locale={locale} namespaces={["CheckoutSuccess"]}>
      <CheckoutSuccess
        orderId={orderId && !Number.isNaN(orderId) ? orderId : null}
        sessionId={sessionId}
      />
    </PageMessages>
  );
}
