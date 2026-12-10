/**
 * The customer thank-you / Google review email, without any network: which review link
 * an order gets (the Edge Function's copy and the admin Settings copy must agree), and
 * what sendOrderThankYouEmail does against a fake database and a fake mailer.
 *
 * Run with `npm run test:thank-you`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as adminLinks from '../admin/src/pages/Settings/googleReviewLinks';
import * as sharedLinks from '../supabase/functions/_shared/google-review-links.ts';

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  sent: [] as Array<{ recipientEmails: string[]; templateId?: string; templateVarialbles?: Record<string, unknown> }>,
}));

/** Just enough of the Supabase query builder for the thank-you code. */
function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let inFilter: [string, unknown[]] | null = null;
      let updateValues: Row | null = null;

      const matching = () =>
        (state.tables[table] ?? []).filter(
          (row) =>
            filters.every(([key, value]) => row[key] === value) &&
            (!inFilter || inFilter[1].includes(row[inFilter[0]])),
        );

      const builder = {
        select: () => builder,
        eq: (key: string, value: unknown) => {
          filters.push([key, value]);
          return builder;
        },
        in: (key: string, values: unknown[]) => {
          inFilter = [key, values];
          return builder;
        },
        update: (values: Row) => {
          updateValues = values;
          return builder;
        },
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
          if (updateValues) {
            for (const row of matching()) Object.assign(row, updateValues);
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: matching(), error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

vi.mock('../supabase/functions/_shared/supabase.ts', () => ({
  createServiceClient: () => fakeClient(),
}));

vi.mock('../supabase/functions/_shared/send-email/index.ts', () => ({
  sendEmail: vi.fn(async (opts: (typeof state.sent)[number]) => {
    state.sent.push(opts);
    return { success: true };
  }),
}));

const { sendOrderThankYouEmail, ThankYouEmailError } = await import(
  '../supabase/functions/_shared/order-thank-you-email.ts'
);

const STORE_LINK = 'https://g.page/r/north-hobart/review';
const DEFAULT_LINK = 'https://g.page/r/saigon-express/review';

function order(overrides: Row = {}): Row {
  return {
    id: 1001,
    status: 'completed',
    customer_name: 'Alex Nguyen',
    customer_email: 'alex@example.com',
    store_id: null,
    requested_pick_up_store_id: 30001,
    thank_you_email_sent_at: null,
    ...overrides,
  };
}

function reviewLinksSetting(links: unknown): Row {
  return { key: 'google_review_links', value: JSON.stringify(links) };
}

describe('Google review links', () => {
  const implementations = [
    ['Edge Function copy', sharedLinks.parseGoogleReviewLinks],
    ['admin Settings copy', adminLinks.parseGoogleReviewLinks],
  ] as const;

  it.each(implementations)('%s reads the setting', (_name, parse) => {
    const links = parse(
      JSON.stringify({ default: DEFAULT_LINK, stores: { '30001': STORE_LINK, '30002': '' } }),
    );
    expect(links).toEqual({ default: DEFAULT_LINK, stores: { '30001': STORE_LINK } });
  });

  it.each(implementations)('%s copes with a missing or broken setting', (_name, parse) => {
    expect(parse(undefined)).toEqual({ default: '', stores: {} });
    expect(parse('not json')).toEqual({ default: '', stores: {} });
    expect(parse('[1,2]')).toEqual({ default: '', stores: {} });
  });

  it('uses the restaurant link, else the default, else nothing', () => {
    const links = { default: DEFAULT_LINK, stores: { '30001': STORE_LINK } };
    expect(sharedLinks.resolveGoogleReviewUrl(links, 30001)).toBe(STORE_LINK);
    expect(sharedLinks.resolveGoogleReviewUrl(links, 30002)).toBe(DEFAULT_LINK);
    expect(sharedLinks.resolveGoogleReviewUrl(links, null)).toBe(DEFAULT_LINK);
    expect(sharedLinks.resolveGoogleReviewUrl({ default: '', stores: {} }, 30001)).toBeNull();
  });

  it('accepts only https links', () => {
    expect(sharedLinks.normalizeReviewUrl('http://g.page/r/x/review')).toBe('');
    expect(sharedLinks.normalizeReviewUrl('g.page/r/x/review')).toBe('');
    expect(sharedLinks.normalizeReviewUrl(` ${STORE_LINK} `)).toBe(STORE_LINK);

    expect(adminLinks.isValidReviewUrl('http://g.page/r/x/review')).toBe(false);
    expect(adminLinks.isValidReviewUrl('')).toBe(true);
    expect(adminLinks.isValidReviewUrl(STORE_LINK)).toBe(true);
    expect(
      adminLinks.countInvalidReviewLinks({ default: 'nope', stores: { '1': STORE_LINK, '2': 'x' } }),
    ).toBe(2);
  });

  it('the admin saves what the Edge Function reads, and drops an empty setting', () => {
    const saved = adminLinks.serializeGoogleReviewLinks({
      default: ` ${DEFAULT_LINK} `,
      stores: { '30001': STORE_LINK, '30002': '  ' },
    });
    expect(sharedLinks.parseGoogleReviewLinks(saved)).toEqual({
      default: DEFAULT_LINK,
      stores: { '30001': STORE_LINK },
    });
    expect(adminLinks.serializeGoogleReviewLinks({ default: ' ', stores: { '1': '' } })).toBeNull();
  });
});

describe('sendOrderThankYouEmail', () => {
  beforeEach(() => {
    state.sent.length = 0;
    state.tables = {
      orders: [order()],
      archived_orders: [],
      store_locations: [
        { id: 30001, name: 'SGE North Hobart' },
        { id: 30002, name: 'Kingston' },
      ],
      settings: [
        reviewLinksSetting({ default: DEFAULT_LINK, stores: { '30001': STORE_LINK } }),
        { key: 'contact_us_phone_number', value: '(03) 6200 0000' },
      ],
    };
  });

  it("sends the restaurant's link and records when it was sent", async () => {
    const result = await sendOrderThankYouEmail(1001);

    expect(result).toMatchObject({
      status: 'sent',
      recipient: 'alex@example.com',
      reviewUrl: STORE_LINK,
      storeName: 'Saigon Express North Hobart',
    });
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0].recipientEmails).toEqual(['alex@example.com']);
    expect(state.sent[0].templateId).toBe('order_thank_you');
    expect(state.sent[0].templateVarialbles).toMatchObject({
      customerName: 'Alex',
      orderId: 'SE-1001',
      storeName: 'Saigon Express North Hobart',
      reviewUrl: STORE_LINK,
      contact_phone: '(03) 6200 0000',
    });
    expect(state.tables.orders[0].thank_you_email_sent_at).toBe(
      result.status === 'sent' ? result.sentAt : 'unexpected',
    );
  });

  it('falls back to the default link (delivery order with only store_id)', async () => {
    state.tables.orders = [order({ requested_pick_up_store_id: null, store_id: 30002 })];

    const result = await sendOrderThankYouEmail(1001);

    expect(result).toMatchObject({ status: 'sent', reviewUrl: DEFAULT_LINK, storeName: 'Kingston' });
  });

  it('does not send twice unless asked to resend', async () => {
    state.tables.orders = [order({ thank_you_email_sent_at: '2026-12-01T00:00:00.000Z' })];

    const skipped = await sendOrderThankYouEmail(1001);
    expect(skipped).toEqual({
      status: 'already_sent',
      orderId: 1001,
      sentAt: '2026-12-01T00:00:00.000Z',
    });
    expect(state.sent).toHaveLength(0);

    const resent = await sendOrderThankYouEmail(1001, { resend: true });
    expect(resent.status).toBe('sent');
    expect(state.sent).toHaveLength(1);
    expect(state.tables.orders[0].thank_you_email_sent_at).not.toBe('2026-12-01T00:00:00.000Z');
  });

  it('sends for an archived order and records it there', async () => {
    state.tables.orders = [];
    state.tables.archived_orders = [order({ id: 1002 })];

    const result = await sendOrderThankYouEmail(1002);

    expect(result.status).toBe('sent');
    expect(state.tables.archived_orders[0].thank_you_email_sent_at).toBeTruthy();
  });

  it.each([
    ['a cancelled order', () => (state.tables.orders = [order({ status: 'cancelled' })]), 400],
    ['an order without an email', () => (state.tables.orders = [order({ customer_email: ' ' })]), 400],
    ['no review link at all', () => (state.tables.settings = []), 400],
    ['an unknown order', () => (state.tables.orders = []), 404],
  ])('refuses %s without sending', async (_name, arrange, status) => {
    arrange();

    const error = await sendOrderThankYouEmail(1001).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ThankYouEmailError);
    expect((error as InstanceType<typeof ThankYouEmailError>).status).toBe(status);
    expect(state.sent).toHaveLength(0);
  });
});
