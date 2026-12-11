-- SEO for the website's dynamic pages (blog posts, menu and catering items).
--
-- 1. blog_posts.updated_at moves only on real edits. Before, every counted page view
--    (record_blog_post_view bumps view_count) also set updated_at, so the sitemap's <lastmod>,
--    the article's dateModified and article:modified_time showed the last view, not the last edit.
-- 2. previous_slugs on blog_posts and products: a slug that changes is remembered, and the
--    website answers the old URL with a permanent redirect to the new one.
-- 3. Three blog posts whose slugs lost their accented letters get clean slugs (the old ones
--    redirect), and links to them inside other posts are rewritten.
-- 4. Catering items get slugs (/catering/<slug>), like menu items; /catering/<id> keeps working.

-- ---------------------------------------------------------------------------
-- 1. blog_posts.updated_at
-- ---------------------------------------------------------------------------
create or replace function public.blog_posts_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  -- Set on purpose by the statement: keep it.
  if new.updated_at is distinct from old.updated_at then
    return new;
  end if;
  -- A view count is not an edit.
  if (to_jsonb(new) - 'view_count' - 'updated_at')
     is distinct from (to_jsonb(old) - 'view_count' - 'updated_at') then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

comment on function public.blog_posts_touch_updated_at() is
  'blog_posts.updated_at: now() on a real edit, unchanged when only view_count changes.';

drop trigger if exists blog_posts_set_updated_at on public.blog_posts;
create trigger blog_posts_set_updated_at
  before update on public.blog_posts
  for each row
  execute function public.blog_posts_touch_updated_at();

-- The stored values are the last view, not the last edit, and the real edit times are lost:
-- start again from the publish date.
update public.blog_posts
set updated_at = coalesce(published_at, created_at);

-- ---------------------------------------------------------------------------
-- 2. previous_slugs
-- ---------------------------------------------------------------------------
alter table public.blog_posts
  add column if not exists previous_slugs text[] not null default '{}'::text[];

comment on column public.blog_posts.previous_slugs is
  'Former slugs of the post, kept by a trigger when a published post''s slug changes. /news/<old> redirects to /news/<slug>.';

create index if not exists blog_posts_previous_slugs_idx
  on public.blog_posts using gin (previous_slugs);

alter table public.products
  add column if not exists previous_slugs text[] not null default '{}'::text[];

comment on column public.products.previous_slugs is
  'Former slugs of a menu or catering item, kept by a trigger when the slug changes. The old page address redirects to the current one.';

create index if not exists products_previous_slugs_idx
  on public.products using gin (previous_slugs)
  where previous_slugs <> '{}'::text[];

create or replace function public.remember_previous_slug()
returns trigger
language plpgsql
as $$
begin
  if new.slug is distinct from old.slug then
    -- A draft post's address was never public: nothing to redirect.
    if coalesce(old.slug, '') <> ''
       and (tg_table_name <> 'blog_posts' or (to_jsonb(old) ->> 'is_published')::boolean) then
      new.previous_slugs := array_append(array_remove(new.previous_slugs, old.slug), old.slug);
    end if;
    -- Taking an old address back: it is the current one again.
    new.previous_slugs := array_remove(new.previous_slugs, new.slug);
  end if;
  return new;
end;
$$;

comment on function public.remember_previous_slug() is
  'Appends the old slug to previous_slugs when the slug changes (blog posts: published ones only).';

drop trigger if exists blog_posts_remember_slug on public.blog_posts;
create trigger blog_posts_remember_slug
  before update of slug on public.blog_posts
  for each row
  execute function public.remember_previous_slug();

drop trigger if exists products_remember_slug on public.products;
create trigger products_remember_slug
  before update of slug on public.products
  for each row
  execute function public.remember_previous_slug();

-- ---------------------------------------------------------------------------
-- 3. Clean slugs for three blog posts
-- ---------------------------------------------------------------------------
do $$
declare
  renames constant text[][] := array[
    ['saigon-express-featured-among-hobart-s-best-vietnamese-b-nh-m',
     'saigon-express-featured-among-hobarts-best-vietnamese-banh-mi'],
    ['saigon-express-featured-by-sbs-vietnamese-and-vietnamplus-bringing-vietnamese-flavours-to-ta-smania',
     'saigon-express-featured-by-sbs-vietnamese-and-vietnamplus'],
    ['saigon-express-proudly-supports-hobart-city-f-c',
     'saigon-express-proudly-supports-hobart-city-fc']
  ];
  old_slug text;
  new_slug text;
  link_pattern text;
begin
  for i in 1 .. array_length(renames, 1) loop
    old_slug := renames[i][1];
    new_slug := renames[i][2];

    -- Skipped when the post was already renamed or the new slug is taken.
    update public.blog_posts
    set slug = new_slug
    where slug = old_slug
      and not exists (select 1 from public.blog_posts taken where taken.slug = new_slug);

    -- Links to the old address inside articles (relative or absolute), only where the slug ends.
    link_pattern := '/news/' || old_slug || '(?=["?#/<[:space:]]|$)';
    update public.blog_posts
    set content = regexp_replace(content, link_pattern, '/news/' || new_slug, 'g')
    where content ~ link_pattern
      and exists (select 1 from public.blog_posts renamed where renamed.slug = new_slug);
  end loop;

  -- The SBS article's title read "Ta smania".
  update public.blog_posts
  set title = replace(title, 'Ta smania', 'Tasmania'),
      excerpt = replace(excerpt, 'Ta smania', 'Tasmania'),
      content = replace(content, 'Ta smania', 'Tasmania')
  where slug = 'saigon-express-featured-by-sbs-vietnamese-and-vietnamplus'
    and (title like '%Ta smania%' or excerpt like '%Ta smania%' or content like '%Ta smania%');
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Catering slugs
-- ---------------------------------------------------------------------------
create extension if not exists unaccent with schema extensions;

-- Same rule as admin/src/lib/slug.ts slugFromName: accents, apostrophes, soft hyphens and
-- zero-width characters dropped, anything else between letters and digits becomes "-", at most
-- 80 characters cut at a "-". unaccent may live in public or extensions, and its one-argument
-- form finds its dictionary through search_path, so the schema is looked up and named.
do $do$
declare
  unaccent_schema text;
begin
  select n.nspname into strict unaccent_schema
  from pg_extension e
  join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'unaccent';

  execute format($sql$
    with named as (
      select
        p.id,
        trim(both '-' from regexp_replace(
          -- The bracket holds ' and U+2019 U+02BC U+00AD U+200B-U+200D U+2060 U+FEFF.
          lower(%1$I.unaccent(%2$L::regdictionary, regexp_replace(
            p.name,
            '[''' || chr(8217) || chr(700) || chr(173) || chr(8203) || '-' || chr(8205)
              || chr(8288) || chr(65279) || ']',
            '', 'g'
          ))),
          '[^a-z0-9]+', '-', 'g'
        )) as base
      from public.products p
      where p.product_type = 'catering'
        and coalesce(p.slug, '') = ''
    ),
    capped as (
      select
        id,
        case
          when base = '' then 'catering-' || id
          -- Cut at the last "-" in the first 81 characters (a single 81+ letter word: at 80).
          when length(base) > 80 then left(regexp_replace(left(base, 81), '-[^-]*$', ''), 80)
          else base
        end as slug
      from named
    ),
    ranked as (
      select id, slug, row_number() over (partition by slug order by id) as n
      from capped
    )
    update public.products p
    set slug = case
      when r.n = 1 and not exists (
        select 1
        from public.products other
        where other.product_type = 'catering'
          and other.slug = r.slug
          and other.id <> r.id
      ) then r.slug
      else r.slug || '-' || r.id
    end
    from ranked r
    where p.id = r.id
      and p.product_type = 'catering'
  $sql$, unaccent_schema, quote_ident(unaccent_schema) || '.unaccent');
end;
$do$;

create unique index if not exists products_catering_slug_key
  on public.products (slug)
  where product_type = 'catering'::public.product_type and slug <> '';

comment on column public.products.slug is
  'Page address of a menu item (/menu/<slug>) or catering item (/catering/<slug>). Unique among catering items.';
