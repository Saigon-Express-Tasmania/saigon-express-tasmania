import { parseStoredItemCustomisation } from '@/lib/order-item-customisation';
import { parseGatewayData } from './SalesOrderGatewayDataPanel';
import supabase from '@/lib/supabase/client';
import type { OrderType } from './orderType';
import type {
  PaymentGateway,
  PaymentMethod,
  PaymentStatus,
  SalesOrderItemForm,
  SalesOrderItemRow,
  SalesOrderPaymentForm,
  SalesOrderRow,
} from './salesOrderShared';

export const ORDER_HEADER_COLUMNS =
  'id, is_testing, order_type, customer_account, customer_name, customer_email, customer_phone, store_id, requested_fulfillment_method, requested_target_date, requested_pick_up_store_id, payment_terms, po_number, subtotal, coupon_code, coupon_discount, wholesale_discount, tax_total, shipping_fee, grand_total, status, notes, cancel_token, tracking_token, shipping_dba_name, shipping_special_instructions, shipping_preferred_window, shipping_address, shipping_city, shipping_state, shipping_postal_code, shipping_country, billing_legal_name, billing_tax_id, billing_address, billing_city, billing_state, billing_postal_code, billing_country, status_updated_at, created_at';

/** Live orders: the header plus columns that drafts don't have. */
export const ORDER_COLUMNS = `${ORDER_HEADER_COLUMNS}, thank_you_email_sent_at`;

export const DRAFT_ORDER_COLUMNS = `${ORDER_HEADER_COLUMNS}, expires_at, updated_at`;

export const ARCHIVED_ORDER_COLUMNS = `${ORDER_HEADER_COLUMNS}, thank_you_email_sent_at, archived_reason, archived_at, updated_at`;

export const ORDER_ITEM_SELECT =
  'id, order_id, item_type, product_id, sku, name, quantity, uom, unit_price, line_total, customisation';

export const ORDER_PAYMENT_SELECT =
  'id, order_id, amount, status, mode, method, gateway, gateway_transaction_id, gateway_data, notes';

export function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDatetimeLocalValue(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function formatTargetDateDisplay(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export type DraftStalePeriod = '24h' | '48h' | '72h' | '1w' | '1m';

export const DRAFT_STALE_PERIOD_OPTIONS: {
  value: DraftStalePeriod;
  label: string;
  ms: number;
}[] = [
  { value: '24h', label: '24 hours', ms: 24 * 60 * 60 * 1000 },
  { value: '48h', label: '48 hours', ms: 48 * 60 * 60 * 1000 },
  { value: '72h', label: '72 hours', ms: 72 * 60 * 60 * 1000 },
  { value: '1w', label: '1 week', ms: 7 * 24 * 60 * 60 * 1000 },
  { value: '1m', label: '1 month', ms: 30 * 24 * 60 * 60 * 1000 },
];

export function isDraftOrderStale(
  updatedAt: string | null | undefined,
  period: DraftStalePeriod,
  now = Date.now(),
): boolean {
  if (!updatedAt) return false;
  const option = DRAFT_STALE_PERIOD_OPTIONS.find((entry) => entry.value === period);
  if (!option) return false;
  const touchedAt = new Date(updatedAt).getTime();
  if (Number.isNaN(touchedAt)) return false;
  return now - touchedAt >= option.ms;
}

export function mapDbItemToForm(row: SalesOrderItemRow): SalesOrderItemForm {
  const productId = Number(row.product_id ?? 0);
  const customisation = parseStoredItemCustomisation(row.customisation);
  return {
    menu_item_id: productId,
    sku: row.sku,
    qty: Number(row.quantity),
    unit_price: Number(row.unit_price),
    item_name: row.name,
    uom: row.uom,
    ...(customisation ? { customisation } : {}),
  };
}

export function buildOrderItemInsertRows(
  orderId: number,
  orderType: OrderType,
  items: SalesOrderItemForm[],
) {
  return items.map((item) => {
    const lineTotal = item.qty * item.unit_price;
    return {
      order_id: orderId,
      item_type: orderType,
      product_id: item.menu_item_id,
      sku: item.sku.trim() || item.item_name.trim(),
      name: item.item_name.trim(),
      quantity: item.qty,
      uom: item.uom,
      is_catch_weight: false,
      unit_price: item.unit_price.toFixed(2),
      line_total: lineTotal.toFixed(2),
      ...(item.customisation ? { customisation: item.customisation } : {}),
    };
  });
}

export async function fetchOrderItems(orderId: number): Promise<SalesOrderItemRow[]> {
  const { data, error } = await supabase
    .from('order_items')
    .select(ORDER_ITEM_SELECT)
    .eq('order_id', orderId)
    .order('id', { ascending: true });

  if (error) throw error;
  return (data ?? []) as SalesOrderItemRow[];
}

export async function replaceOrderItems(
  orderId: number,
  orderType: OrderType,
  items: SalesOrderItemForm[],
): Promise<void> {
  const { error: deleteError } = await supabase
    .from('order_items')
    .delete()
    .eq('order_id', orderId);
  if (deleteError) throw deleteError;

  if (items.length === 0) return;

  const { error: insertError } = await supabase
    .from('order_items')
    .insert(buildOrderItemInsertRows(orderId, orderType, items));
  if (insertError) throw insertError;
}

export async function fetchLatestPayment(
  orderId: number,
): Promise<SalesOrderPaymentForm | null> {
  const { data, error } = await supabase
    .from('order_payments')
    .select(ORDER_PAYMENT_SELECT)
    .eq('order_id', orderId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  const row = data as Record<string, unknown>;
  return {
    status: String(row.status ?? 'unpaid') as PaymentStatus,
    mode: (row.mode as 'test' | 'live' | null) ?? null,
    method: String(row.method ?? 'other') as PaymentMethod,
    gateway: String(row.gateway ?? 'none') as PaymentGateway,
    gateway_transaction_id: String(row.gateway_transaction_id ?? ''),
    gateway_data: parseGatewayData(row.gateway_data),
    amount: String(row.amount ?? '0.00'),
  };
}

export async function fetchPaymentStatusByOrderIds(
  orderIds: number[],
): Promise<Map<number, PaymentStatus>> {
  const map = new Map<number, PaymentStatus>();
  if (orderIds.length === 0) return map;

  const { data, error } = await supabase
    .from('order_payments')
    .select('order_id, status, created_at')
    .in('order_id', orderIds)
    .order('created_at', { ascending: false });

  if (error) throw error;

  for (const row of data ?? []) {
    const record = row as Record<string, unknown>;
    const orderId = Number(record.order_id);
    if (!map.has(orderId)) {
      map.set(orderId, String(record.status ?? 'unpaid') as PaymentStatus);
    }
  }

  return map;
}

export async function saveOrderPayment(
  orderId: number,
  payment: SalesOrderPaymentForm,
): Promise<void> {
  const payload = {
    order_id: orderId,
    amount: Number(payment.amount).toFixed(2),
    status: payment.status,
    mode: payment.mode,
    method: payment.method,
    gateway: payment.gateway,
    gateway_transaction_id: payment.gateway_transaction_id.trim(),
    notes: '',
  };

  const { data: existing, error: fetchError } = await supabase
    .from('order_payments')
    .select('id')
    .eq('order_id', orderId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (fetchError) throw fetchError;

  if (existing?.id) {
    const { error } = await supabase
      .from('order_payments')
      .update(payload)
      .eq('id', existing.id);
    if (error) throw error;
    return;
  }

  const { error } = await supabase.from('order_payments').insert(payload);
  if (error) throw error;
}

export const SALES_ORDERS_PER_PAGE_OPTIONS = [10, 25, 50, 100] as const;

function applySalesOrdersSearchFilter<T extends { or: (filters: string) => T }>(
  query: T,
  search: string,
): T {
  const term = search.trim();
  if (!term) return query;

  const escaped = term.replace(/[%_]/g, '\\$&');
  if (/^\d+$/.test(term)) {
    return query.or(
      `id.eq.${term},customer_name.ilike.%${escaped}%,customer_email.ilike.%${escaped}%,customer_phone.ilike.%${escaped}%`,
    );
  }

  return query.or(
    `customer_name.ilike.%${escaped}%,customer_email.ilike.%${escaped}%,customer_phone.ilike.%${escaped}%`,
  );
}

export async function fetchSalesOrdersPage(input: {
  orderType: OrderType;
  isTesting: boolean;
  page: number;
  perPage: number;
  search?: string;
}): Promise<{ rows: SalesOrderRow[]; totalCount: number }> {
  const { orderType, isTesting, page, perPage, search = '' } = input;
  const from = (page - 1) * perPage;
  const to = from + perPage - 1;

  let query = supabase
    .from('orders')
    .select(ORDER_COLUMNS, { count: 'exact' })
    .eq('order_type', orderType)
    .eq('is_testing', isTesting)
    .order('id', { ascending: false });

  query = applySalesOrdersSearchFilter(query, search);

  const { data, error, count } = await query.range(from, to);
  if (error) throw error;

  const rows = (data ?? []) as SalesOrderRow[];
  const paymentMap = await fetchPaymentStatusByOrderIds(rows.map((row) => row.id));

  return {
    rows: rows.map((row) => ({
      ...row,
      payment_status: paymentMap.get(row.id) ?? 'unpaid',
    })),
    totalCount: count ?? 0,
  };
}
