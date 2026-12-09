-- Where each order came from, so we can tell which Facebook post sold.
--
--   utm_source, utm_medium, utm_campaign  the first UTM tags of the customer's visit
--   fbclid_present                        the visit arrived with a Facebook click id
--                                         (the id itself is never stored)
--
-- The website sends them with new catering and wholesale orders when the visitor
-- accepted analytics cookies; the checkout and catering-order functions check them
-- (supabase/functions/_shared/order-attribution.ts). All null = nothing recorded.
-- They are marketing labels, not customer details: no customer-facing page, email
-- or Stripe call reads them.
--
-- Orders move between three tables, so all three get the columns:
--   draft_orders -> orders            card checkout (move_draft_to_paid_order)
--   orders       -> archived_orders   archive / cancel (archive_and_delete_order,
--                                     cancel_catering_order)
-- Those functions copy a fixed list of columns. Two triggers below carry the tags
-- across instead of redefining them. Pending catering orders
-- (create_pending_catering_order) get theirs from the catering-order function
-- right after the order is saved.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------
-- Same rule as cleanAttributionValue() in _shared/order-attribution.ts:
-- 1-100 letters, digits, spaces and . _ ~ + -

alter table public.draft_orders
  add column utm_source text
    constraint draft_orders_utm_source_check check (utm_source ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column utm_medium text
    constraint draft_orders_utm_medium_check check (utm_medium ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column utm_campaign text
    constraint draft_orders_utm_campaign_check check (utm_campaign ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column fbclid_present boolean;

alter table public.orders
  add column utm_source text
    constraint orders_utm_source_check check (utm_source ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column utm_medium text
    constraint orders_utm_medium_check check (utm_medium ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column utm_campaign text
    constraint orders_utm_campaign_check check (utm_campaign ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column fbclid_present boolean;

alter table public.archived_orders
  add column utm_source text
    constraint archived_orders_utm_source_check check (utm_source ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column utm_medium text
    constraint archived_orders_utm_medium_check check (utm_medium ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column utm_campaign text
    constraint archived_orders_utm_campaign_check check (utm_campaign ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  add column fbclid_present boolean;

comment on column public.orders.utm_source is
  'First utm_source of the customer''s visit (e.g. facebook). Marketing label; null when not recorded.';
comment on column public.orders.utm_medium is
  'First utm_medium of the customer''s visit (e.g. social). Marketing label; null when not recorded.';
comment on column public.orders.utm_campaign is
  'First utm_campaign of the customer''s visit; for Facebook posts, the post''s draft name. Null when not recorded.';
comment on column public.orders.fbclid_present is
  'The visit arrived with a Facebook click id (fbclid). The id itself is not stored. Null when nothing was recorded.';

-- Orders per post.
create index orders_utm_campaign_idx
  on public.orders (utm_campaign)
  where utm_campaign is not null;

-- ---------------------------------------------------------------------------
-- draft_orders -> orders
-- ---------------------------------------------------------------------------
-- move_draft_to_paid_order() inserts the paid order with the draft's id while the
-- draft still exists. Drafts and orders share public.order_id_seq, so an order
-- that did not come from a draft never finds one with its id.

create or replace function public.copy_order_attribution_from_draft()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.utm_source is null
    and new.utm_medium is null
    and new.utm_campaign is null
    and new.fbclid_present is null then
    select d.utm_source, d.utm_medium, d.utm_campaign, d.fbclid_present
    into new.utm_source, new.utm_medium, new.utm_campaign, new.fbclid_present
    from public.draft_orders as d
    where d.id = new.id;
  end if;
  return new;
end;
$$;

comment on function public.copy_order_attribution_from_draft() is
  'Trigger: a paid order promoted from a draft keeps the draft''s utm_* and fbclid_present.';

create trigger orders_copy_attribution_from_draft
  before insert on public.orders
  for each row
  execute function public.copy_order_attribution_from_draft();

-- ---------------------------------------------------------------------------
-- orders -> archived_orders
-- ---------------------------------------------------------------------------
-- archive_and_delete_order() and cancel_catering_order() insert the archived copy
-- (same id) before they delete the order.

create or replace function public.copy_order_attribution_from_order()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.utm_source is null
    and new.utm_medium is null
    and new.utm_campaign is null
    and new.fbclid_present is null then
    select o.utm_source, o.utm_medium, o.utm_campaign, o.fbclid_present
    into new.utm_source, new.utm_medium, new.utm_campaign, new.fbclid_present
    from public.orders as o
    where o.id = new.id;
  end if;
  return new;
end;
$$;

comment on function public.copy_order_attribution_from_order() is
  'Trigger: an archived order keeps the live order''s utm_* and fbclid_present.';

create trigger archived_orders_copy_attribution_from_order
  before insert on public.archived_orders
  for each row
  execute function public.copy_order_attribution_from_order();
