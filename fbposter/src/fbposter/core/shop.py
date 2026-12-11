"""What the website sells: menu, catering packs, promotions, stores and its pages. Only reads.

The menu, promotions and stores are read with the website's public key, so the database's own
rules decide what can be seen. Sales totals need the service-role key. Of them only the number
sold per product is kept: never who ordered, where to, or what they wrote.
"""

from __future__ import annotations

import hashlib
import html
import os
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import quote, urlsplit

import httpx
from dotenv import dotenv_values
from PIL import Image
from pydantic import BaseModel, SecretStr, ValidationError

from fbposter.core.config import Paths, Settings
from fbposter.core.errors import DatabaseError, ShopError
from fbposter.core.images import UnreadableImage, open_image, shrink, to_jpeg

if TYPE_CHECKING:
    from fbposter.core.db import Remote

MAX_AGE = timedelta(days=1)
DEFAULT_SITE = "https://saigonexpress.com.au"
# The database hands out at most this many rows per request.
PAGE_ROWS = 1000
MAX_PAGES = 100
# Order numbers per request for their items; keeps the address well under any length limit.
ID_BATCH = 200
SALES_DAYS = 90
RECENT_DAYS = 30
MAX_PHOTO_BYTES = 15 * 1024 * 1024
MAX_SITEMAP_BYTES = 5 * 1024 * 1024
LONGEST_PHOTO = 2048
TIMEOUT = 30.0
ABOUT_LENGTH = 160

# Order statuses (public.order_status). Cancelled orders are neither.
SOLD = frozenset(
    {"confirmed", "preparing", "packed", "ready_to_pickup", "out_for_delivery", "completed"}
)
REQUESTED = frozenset({"pending", "awaiting_payment"})
# Menu and catering orders. Wholesale is for businesses, and its products are not posted about.
ORDER_TYPES = ("delivery", "pickup", "catering")

DishKind = Literal["menu", "catering"]
_PRODUCT_TYPES: dict[DishKind, str] = {"menu": "alacarte", "catering": "catering"}
# Words in store names that say nothing about which store it is.
_NAME_NOISE = frozenset({"sge", "saigon", "express", "the", "and", "store", "restaurant"})


class Dish(BaseModel):
    """A menu item or a catering pack on the website."""

    id: int
    kind: DishKind
    name: str
    category: str = ""
    about: str = ""
    popular: bool = False
    photo: str = ""
    # Its page on our site, without the address of the site, such as /menu/pho-bo.
    link: str
    # None: sales were not read.
    sold_30: int | None = None
    sold_90: int | None = None
    requested_90: int | None = None

    def line(self) -> str:
        """One short line for Claude: id | name | category | popular | sales | photo | link."""
        parts = [str(self.id), self.name, self.category or "-"]
        if self.popular:
            parts.append("popular")
        if self.sold_90 is not None:
            parts.append(f"sold {self.sold_30 or 0} in 30 days, {self.sold_90} in 90")
            if self.requested_90:
                parts.append(f"{self.requested_90} more asked for")
        parts += ["has photo" if self.photo else "no photo", self.link]
        return " | ".join(" ".join(part.split()) for part in parts)


class Promotion(BaseModel):
    id: int
    title: str
    about: str = ""
    label: str = ""
    link: str = ""
    starts_at: datetime | None = None
    expires_at: datetime | None = None

    def live(self, when: datetime) -> bool:
        if self.starts_at and self.starts_at > when:
            return False
        return not (self.expires_at and self.expires_at <= when)

    def line(self) -> str:
        parts = [self.title, self.label, self.about]
        if self.expires_at:
            parts.append(f"ends {self.expires_at.date().isoformat()}")
        parts.append(self.link)
        return " | ".join(" ".join(part.split()) for part in parts if part)


class Store(BaseModel):
    id: int
    name: str
    suburb: str = ""
    # The store's own ordering site, where menu orders are placed.
    ordering: str = ""
    # Its page on our site, from sitemap.xml. Empty when the sitemap has none for it.
    page: str = ""

    def line(self) -> str:
        parts = [self.name, self.suburb, self.page, self.ordering and f"orders: {self.ordering}"]
        return " | ".join(part for part in parts if part)


class ShopData(BaseModel):
    """What was read from the website, saved for a day in data/shop.json."""

    fetched_at: datetime
    site: str = DEFAULT_SITE
    dishes: list[Dish] = []
    promotions: list[Promotion] = []
    stores: list[Store] = []
    # Every English page in sitemap.xml, such as /menu/pho-bo. Empty: the sitemap was not read.
    pages: list[str] = []
    # How many orders the sales totals count. None: they were not read.
    orders_counted: int | None = None
    # What could not be read, in words. The rest is still good.
    problems: list[str] = []

    def menu(self) -> list[Dish]:
        return [dish for dish in self.dishes if dish.kind == "menu"]

    def catering(self) -> list[Dish]:
        return [dish for dish in self.dishes if dish.kind == "catering"]

    def dish(self, dish_id: int) -> Dish | None:
        return next((dish for dish in self.dishes if dish.id == dish_id), None)

    def live_promotions(self, when: datetime) -> list[Promotion]:
        return [promotion for promotion in self.promotions if promotion.live(when)]

    def find_store(self, name: str) -> list[Store]:
        """The stores this name could mean: by name, by name without "SGE", or by suburb."""
        wanted = _words(name) - _NAME_NOISE
        if not wanted:
            return []
        same_id = [store for store in self.stores if name.strip() == str(store.id)]
        if same_id:
            return same_id
        exact = [store for store in self.stores if _store_words(store) == wanted]
        if exact:
            return exact
        return [
            store
            for store in self.stores
            if wanted <= _store_words(store) or wanted <= _words(store.suburb)
        ]

    def url(self, path: str) -> str:
        return f"{self.site}{path}" if path.startswith("/") else path

    def site_hosts(self) -> set[str]:
        return _site_hosts(self.site)

    def ordering_hosts(self) -> set[str]:
        return {urlsplit(store.ordering).hostname or "" for store in self.stores} - {""}

    def allows(self, url: str) -> bool:
        """Whether a post may send people to this address."""
        parts = urlsplit(url if "://" in url else f"https://{url}")
        host = (parts.hostname or "").lower()
        if parts.scheme not in ("https", "http"):
            return False
        if host in self.ordering_hosts():
            return True
        if host not in self.site_hosts():
            return False
        path = parts.path.rstrip("/") or "/"
        if path == "/vi" or path.startswith("/vi/"):
            path = path.removeprefix("/vi") or "/"
        return not self.pages or path in self.pages


@dataclass(frozen=True)
class Connection:
    """Where the database is and the keys to read it. Never printed."""

    url: str
    public_key: str = field(repr=False)
    service_key: SecretStr | None = field(default=None, repr=False)

    @property
    def host(self) -> str:
        return urlsplit(self.url).hostname or ""


def connection(paths: Paths, settings: Settings) -> Connection | None:
    """The database settings, or None when there are none.

    SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY come from fbposter's .env, and when they are not
    there from the website's .env.local, where they are public anyway. Only that file is read,
    not the environment, so a value meant for another project is never picked up.
    """
    url = settings.supabase_url
    key = settings.supabase_publishable_key
    if not url or not key:
        site = _site_values(paths.site_env)
        url = url or site.get("NEXT_PUBLIC_SUPABASE_URL", "").strip()
        key = key or site.get("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "").strip()
    if not url or not key:
        return None
    if not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?/?", url):
        raise ShopError("The website's database address is not a https:// address. Check it.")
    if not re.fullmatch(r"[!-~]+", key):
        raise ShopError("The website's public database key contains spaces. Paste it again.")
    return Connection(url.rstrip("/"), key, settings.supabase_service_role_key)


def load_shop(paths: Paths) -> ShopData | None:
    try:
        return ShopData.model_validate_json(paths.shop.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError, ValidationError):
        # Read again from the website; nothing in it is lost.
        return None


def shop_data(
    paths: Paths,
    settings: Settings,
    *,
    now: datetime | None = None,
    again: bool = False,
    on_step: Callable[[str], None] = lambda step: None,
    remote: Remote | None = None,
) -> tuple[ShopData | None, list[str]]:
    """What the website sells, read at most once a day, and what went wrong reading it.

    A failure is not fatal: the last copy is used, or none, and the posts are planned without it.
    In database mode the sales totals come from the database's fb_product_sales().
    """
    now = now or datetime.now(UTC)
    saved = load_shop(paths)
    if saved and not again and timedelta(0) <= now - saved.fetched_at < MAX_AGE:
        return saved, []
    try:
        link = connection(paths, settings)
    except ShopError as error:
        return saved, [str(error)]
    if link is None:
        return saved, [
            "The website's database is not set up, so the posts do not know the menu. Add "
            "SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY under File > Settings > Website."
        ]
    try:
        fresh = read_shop(link, now=now, on_step=on_step, remote=remote)
    except ShopError as error:
        if saved:
            return saved, [f"{error} Using what was read on {saved.fetched_at.date()}."]
        return None, [str(error)]
    save_shop(paths, fresh)
    return fresh, list(fresh.problems)


def save_shop(paths: Paths, shop: ShopData) -> None:
    paths.shop.parent.mkdir(parents=True, exist_ok=True)
    temporary = paths.shop.with_suffix(".tmp")
    temporary.write_text(shop.model_dump_json(indent=1), encoding="utf-8", newline="\n")
    os.replace(temporary, paths.shop)


def read_shop(
    link: Connection,
    *,
    now: datetime | None = None,
    on_step: Callable[[str], None] = lambda step: None,
    remote: Remote | None = None,
) -> ShopData:
    """Everything, straight from the website. Raises ShopError when the menu cannot be read."""
    now = now or datetime.now(UTC)
    problems: list[str] = []
    with _Database(link, link.public_key) as database:
        on_step("Reading the website's menu")
        dishes = [dish for kind in _PRODUCT_TYPES for dish in _dishes(database, kind)]
        promotions = _promotions(database)
        stores = _stores(database)
        site = _site_address(database)

    on_step("Reading the website's pages")
    pages: list[str] = []
    try:
        pages = _sitemap(site)
    except ShopError as error:
        problems.append(str(error))
    _match_store_pages(stores, pages)

    orders_counted = None
    if remote is not None:
        on_step("Counting what sold in the last 90 days")
        try:
            orders_counted = _add_shared_sales(remote, dishes)
        except DatabaseError as error:
            problems.append(f"Sales totals were not read. {error.message}")
    elif link.service_key is None:
        problems.append(
            "Sales totals were not read: SUPABASE_SERVICE_ROLE_KEY is not set. Posts are "
            "planned without knowing what sells."
        )
    else:
        on_step("Counting what sold in the last 90 days")
        try:
            with _Database(link, link.service_key.get_secret_value()) as database:
                orders_counted = _add_sales(database, dishes, now)
        except ShopError as error:
            problems.append(f"Sales totals were not read. {error}")
    return ShopData(
        fetched_at=now,
        site=site,
        dishes=dishes,
        promotions=promotions,
        stores=stores,
        pages=pages,
        orders_counted=orders_counted,
        problems=problems,
    )


def dish_photo(paths: Paths, dish: Dish) -> Image.Image | None:
    """The dish's photo from the website, saved the first time. None when it cannot be had."""
    if not dish.photo:
        return None
    digest = hashlib.sha256(dish.photo.encode()).hexdigest()[:12]
    saved = paths.shop_images / f"{dish.id}-{digest}.jpg"
    if saved.is_file():
        try:
            return open_image(saved)
        except UnreadableImage:
            saved.unlink(missing_ok=True)
    content = _download(dish.photo)
    if content is None:
        return None
    try:
        image = shrink(open_image(content), LONGEST_PHOTO)
    except UnreadableImage:
        return None
    saved.parent.mkdir(parents=True, exist_ok=True)
    temporary = saved.with_suffix(".tmp")
    temporary.write_bytes(to_jpeg(image, quality=92))
    os.replace(temporary, saved)
    return image


# Reading the database


class _Database:
    """The database's web interface, with one key. Only used for reading."""

    def __init__(self, link: Connection, key: str) -> None:
        self._http = httpx.Client(
            base_url=f"{link.url}/rest/v1",
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=TIMEOUT,
        )

    def __enter__(self) -> _Database:
        return self

    def __exit__(self, *problem: object) -> None:
        self._http.close()

    def rows(self, table: str, query: dict[str, str]) -> Iterator[dict[str, Any]]:
        """Every row that matches, a page at a time. `query` must hold an `order`."""
        for page in range(MAX_PAGES):
            params = {**query, "limit": str(PAGE_ROWS), "offset": str(page * PAGE_ROWS)}
            batch = self._get(table, params)
            yield from batch
            if len(batch) < PAGE_ROWS:
                return
        raise ShopError(f"The website's {table} table has more rows than fbposter reads.")

    def _get(self, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        try:
            response = self._http.get(f"/{table}", params=params)
        except httpx.HTTPError as error:
            # The error names the address, never the key, which travels in a header.
            raise ShopError(
                f"Could not reach the website's database ({type(error).__name__})."
            ) from None
        if response.status_code in (401, 403):
            raise ShopError(
                f"The website's database refused the key when reading {table}. Check the "
                "Website settings."
            )
        if response.status_code != 200:
            raise ShopError(
                f"The website's database answered {response.status_code} when reading {table}"
                f"{_database_message(response)}."
            )
        try:
            body = response.json()
        except ValueError:
            body = None
        if not isinstance(body, list):
            raise ShopError(f"The website's database sent something unexpected for {table}.")
        return [row for row in body if isinstance(row, dict)]


def _database_message(response: httpx.Response) -> str:
    try:
        message = response.json().get("message")
    except (ValueError, AttributeError):
        return ""
    return f": {' '.join(str(message).split())[:200]}" if message else ""


def _dishes(database: _Database, kind: DishKind) -> list[Dish]:
    rows = database.rows(
        "products",
        {
            "select": "id,name,category,description,slug,is_popular,image_urls,image_url",
            "product_type": f"eq.{_PRODUCT_TYPES[kind]}",
            # The database lets anyone see available products; unpublished ones are hidden here.
            "is_available": "eq.true",
            "is_published": "eq.true",
            "order": "id",
        },
    )
    dishes = []
    for row in rows:
        dish_id = _number(row.get("id"))
        name = _text(row.get("name"))
        if dish_id is None or not name:
            continue
        slug = _text(row.get("slug"))
        # /menu/<slug> or /catering/<slug>, the id when there is no slug (the sitemap's addresses).
        # Keep in step with admin/src/lib/ai/scopes/facebook/data.ts.
        link = f"/{kind}/{quote(slug, safe='')}" if slug else f"/{kind}/{dish_id}"
        dishes.append(
            Dish(
                id=dish_id,
                kind=kind,
                name=name,
                category=_text(row.get("category")),
                about=_short(_text(row.get("description"))),
                popular=row.get("is_popular") is True,
                photo=_photo_address(row.get("image_urls"), row.get("image_url")),
                link=link,
            )
        )
    return dishes


def _photo_address(sizes: object, single: object) -> str:
    """The largest of the sizes the website keeps, else the single address."""
    if isinstance(sizes, dict):
        widths = sorted(
            (int(width), _text(url))
            for width, url in sizes.items()
            if re.fullmatch(r"[0-9]{1,5}", str(width)) and _text(url)
        )
        if widths:
            return _https(widths[-1][1])
    return _https(_text(single))


def _promotions(database: _Database) -> list[Promotion]:
    rows = database.rows(
        "promotions",
        {
            "select": "id,title,description,badge,discount_label,cta_href,starts_at,expires_at",
            "is_active": "eq.true",
            "order": "sort_order,id",
        },
    )
    promotions = []
    for row in rows:
        promotion_id = _number(row.get("id"))
        title = _text(row.get("title"))
        if promotion_id is None or not title:
            continue
        promotions.append(
            Promotion(
                id=promotion_id,
                title=title,
                about=_short(_text(row.get("description"))),
                label=_text(row.get("discount_label")) or _text(row.get("badge")),
                link=_text(row.get("cta_href")),
                starts_at=_time(row.get("starts_at")),
                expires_at=_time(row.get("expires_at")),
            )
        )
    return promotions


def _stores(database: _Database) -> list[Store]:
    rows = database.rows(
        "store_locations",
        {
            "select": "id,name,suburb,delivery_url",
            "is_active": "eq.true",
            "order": "sort_order,id",
        },
    )
    stores = []
    for row in rows:
        store_id = _number(row.get("id"))
        name = _text(row.get("name"))
        if store_id is None or not name:
            continue
        ordering = _text(row.get("delivery_url"))
        if ordering and "://" not in ordering:
            ordering = f"https://{ordering}"
        stores.append(
            Store(
                id=store_id, name=name, suburb=_text(row.get("suburb")), ordering=_https(ordering)
            )
        )
    return stores


def _site_address(database: _Database) -> str:
    rows = list(
        database.rows("settings", {"select": "key,value", "key": "eq.site_url", "order": "key"})
    )
    value = _text(rows[0].get("value")) if rows else ""
    return value.rstrip("/") if re.fullmatch(r"https://[a-z0-9.-]+/?", value) else DEFAULT_SITE


def _add_sales(database: _Database, dishes: list[Dish], now: datetime) -> int:
    """Put the number sold and asked for on each dish. Returns how many orders were counted."""
    since = now - timedelta(days=SALES_DAYS)
    recent = now - timedelta(days=RECENT_DAYS)
    query = {
        # Only what is needed to count: no names, addresses, notes or totals.
        "select": "id,status,created_at",
        "order_type": f"in.({','.join(ORDER_TYPES)})",
        "is_testing": "eq.false",
        "created_at": f"gte.{since.strftime('%Y-%m-%dT%H:%M:%SZ')}",
        "order": "id",
    }
    orders: dict[int, tuple[str, bool]] = {}
    for row in database.rows("orders", query):
        _count_order(orders, row, recent)
    archived = {**query, "select": "id,status,created_at,archived_reason"}
    for row in database.rows("archived_orders", archived):
        if not _text(row.get("archived_reason")).startswith("cancel"):
            _count_order(orders, row, recent)

    sold_30: dict[int, float] = {}
    sold_90: dict[int, float] = {}
    requested: dict[int, float] = {}
    numbers = sorted(orders)
    for start in range(0, len(numbers), ID_BATCH):
        batch = numbers[start : start + ID_BATCH]
        items = database.rows(
            "order_items",
            {
                # Never customisation: it can hold what the customer wrote.
                "select": "order_id,product_id,quantity",
                "order_id": f"in.({','.join(map(str, batch))})",
                "order": "id",
            },
        )
        for item in items:
            order = orders.get(_number(item.get("order_id")) or -1)
            product = _number(item.get("product_id"))
            quantity = item.get("quantity")
            if order is None or product is None or not isinstance(quantity, int | float | str):
                continue
            try:
                amount = float(quantity)
            except ValueError:
                continue
            status, is_recent = order
            if status in SOLD:
                sold_90[product] = sold_90.get(product, 0) + amount
                if is_recent:
                    sold_30[product] = sold_30.get(product, 0) + amount
            else:
                requested[product] = requested.get(product, 0) + amount
    for dish in dishes:
        dish.sold_30 = round(sold_30.get(dish.id, 0))
        dish.sold_90 = round(sold_90.get(dish.id, 0))
        dish.requested_90 = round(requested.get(dish.id, 0))
    return len(orders)


def _add_shared_sales(remote: Remote, dishes: list[Dish]) -> int:
    """The same totals as _add_sales, worked out by the database's fb_product_sales(), which
    reads no order rows out: only quantities per product."""
    body = remote.db.rpc("fb_product_sales", {"p_days": SALES_DAYS, "p_recent_days": RECENT_DAYS})
    if not isinstance(body, dict) or not isinstance(body.get("products"), list):
        raise DatabaseError("fb_product_sales sent something unexpected.")
    totals: dict[int, tuple[int, int, int]] = {}
    for item in body["products"]:
        if not isinstance(item, dict):
            continue
        product = _number(item.get("product_id"))
        if product is None:
            continue
        totals[product] = (
            _number(item.get("sold_30")) or 0,
            _number(item.get("sold_90")) or 0,
            _number(item.get("requested_90")) or 0,
        )
    for dish in dishes:
        dish.sold_30, dish.sold_90, dish.requested_90 = totals.get(dish.id, (0, 0, 0))
    return _number(body.get("orders_counted")) or 0


def _count_order(
    orders: dict[int, tuple[str, bool]], row: dict[str, Any], recent: datetime
) -> None:
    order_id = _number(row.get("id"))
    status = _text(row.get("status"))
    created = _time(row.get("created_at"))
    if order_id is not None and (status in SOLD or status in REQUESTED):
        orders[order_id] = (status, bool(created and created >= recent))


# The website's pages


def _sitemap(site: str) -> list[str]:
    """The English pages the website lists, as paths. The Vietnamese ones are the same under /vi."""
    content = _download(f"{site}/sitemap.xml", kinds=("application/xml", "text/xml"))
    if content is None:
        raise ShopError(f"Could not read {site}/sitemap.xml, so links to pages are not checked.")
    hosts = _site_hosts(site)
    pages = set()
    for address in re.findall(r"<loc>\s*([^<]+?)\s*</loc>", content.decode("utf-8", "replace")):
        parts = urlsplit(html.unescape(address))
        path = parts.path.rstrip("/") or "/"
        if (parts.hostname or "") in hosts and path != "/vi" and not path.startswith("/vi/"):
            pages.add(path)
    if not pages:
        raise ShopError(f"{site}/sitemap.xml lists no pages, so links to pages are not checked.")
    return sorted(pages)


def _match_store_pages(stores: list[Store], pages: list[str]) -> None:
    """Give each store its /stores/... page. The page names cannot be made from the store names,
    so each store gets the page whose name shares the most words with it."""
    candidates = [page for page in pages if page.startswith("/stores/")]
    pairs = []
    for store in stores:
        own = _store_words(store)
        for page in candidates:
            words = _words(page.removeprefix("/stores/").replace("-", " "))
            shared = len(own & words)
            if shared:
                pairs.append((shared, -len(words - own), store.id, page))
    taken_stores: set[int] = set()
    taken_pages: set[str] = set()
    for _, _, store_id, page in sorted(pairs, reverse=True):
        if store_id in taken_stores or page in taken_pages:
            continue
        taken_stores.add(store_id)
        taken_pages.add(page)
        next(store for store in stores if store.id == store_id).page = page


def _site_hosts(site: str) -> set[str]:
    bare = (urlsplit(site).hostname or "").removeprefix("www.")
    return {bare, f"www.{bare}"}


def _store_words(store: Store) -> set[str]:
    return _words(store.name) - _NAME_NOISE


def _words(text: str) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", text.lower()))


# Downloads without any key


def _download(url: str, *, kinds: tuple[str, ...] = ("image/",)) -> bytes | None:
    """A file from our own web hosts. None when it is not one, or cannot be had."""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    ours = host == "saigonexpress.com.au" or host.endswith(
        (".saigonexpress.com.au", ".supabase.co")
    )
    if parts.scheme != "https" or not ours:
        return None
    limit = MAX_SITEMAP_BYTES if kinds != ("image/",) else MAX_PHOTO_BYTES
    content = b""
    try:
        # A client of its own: no database key ever goes to these hosts.
        with (
            httpx.Client(timeout=TIMEOUT, follow_redirects=False) as http,
            http.stream("GET", url) as response,
        ):
            kind = response.headers.get("content-type", "")
            if response.status_code != 200 or not kind.startswith(kinds):
                return None
            for chunk in response.iter_bytes():
                content += chunk
                if len(content) > limit:
                    return None
    except httpx.HTTPError:
        return None
    return content


# Small helpers


def _site_values(env_file: Path) -> dict[str, str]:
    try:
        if not env_file.is_file():
            return {}
        values = dotenv_values(env_file, encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return {}
    return {name: value for name, value in values.items() if value}


def _text(value: object) -> str:
    return " ".join(str(value).split()) if isinstance(value, str | int | float) else ""


def _number(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.isdigit():
        return int(value)
    return None


def _short(text: str) -> str:
    plain = " ".join(re.sub(r"<[^>]+>", " ", html.unescape(text)).split())
    if len(plain) <= ABOUT_LENGTH:
        return plain
    return plain[: ABOUT_LENGTH - 1].rsplit(" ", 1)[0] + "…"


def _https(url: str) -> str:
    return url if url.startswith("https://") else ""


def _time(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)
