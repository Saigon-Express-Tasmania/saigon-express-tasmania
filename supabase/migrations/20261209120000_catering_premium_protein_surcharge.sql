-- Premium proteins in the catering "Choose your protein" group cost $10 extra each:
-- Crispy Roast Pork, Lemongrass Beef, Grilled Prawns and BBQ Duck (they were $0–$3).
-- BBQ Pork and the chicken and tofu options keep their prices. The group was made in the
-- admin, so it is matched by its key rather than by id; where it does not exist (a fresh
-- database) this changes nothing.

update public.product_customization_options as o
set
  price = 10.00,
  updated_at = now()
from public.product_customizations as g
where o.customization_id = g.id
  and g.kind = 'catering'::public.category_kind
  and g.key = 'choose_your_protein'
  and o.key in ('crispy_roast_pork', 'lemongrass_beef', 'grilled_prawns', 'bbq_duck');
