-- Saigon catering boxes were seeded with a price label (products.price) but a blank
-- products.unit_price. Checkout validation reads unit_price, so these boxes failed with
-- "requires a custom quote and cannot be paid online". Set unit_price to the label amount
-- so they are paid online like Saigon Feast Box (622001). Only blank values are filled,
-- so anything an admin has already entered is kept.

update public.products as p
set
  unit_price = v.unit_price,
  updated_at = now()
from (
  values
    (622002, '130'),
    (622003, '115'),
    (622004, '115'),
    (622005, '140'),
    (622006, '130'),
    (622007, '150'),
    (622008, '140'),
    (622009, '130')
) as v (id, unit_price)
where p.id = v.id
  and p.product_type = 'catering'::public.product_type
  and coalesce(trim(p.unit_price), '') = '';
