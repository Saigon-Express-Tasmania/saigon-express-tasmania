from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta

import httpx
import pytest
import respx

from conftest import (
    CDN,
    NOW,
    PUBLIC_KEY,
    SERVICE_KEY,
    SITE,
    SUPABASE,
    Website,
    connect_website,
)
from fbposter.core import shop as module
from fbposter.core.config import Paths, load_settings
from fbposter.core.errors import ShopError
from fbposter.core.shop import Dish, connection, dish_photo, load_shop, shop_data


@pytest.fixture
def site(paths: Paths) -> Iterator[Website]:
    with respx.mock(assert_all_called=False) as web:
        yield Website(web)


def read(paths: Paths, **options: object) -> tuple[module.ShopData | None, list[str]]:
    return shop_data(paths, load_settings(paths), now=NOW, **options)


def test_what_the_website_sells(paths: Paths, site: Website) -> None:
    connect_website(paths)
    shop, warnings = read(paths)
    assert warnings == []
    assert [dish.id for dish in shop.menu()] == [11, 12, 13]
    assert [dish.id for dish in shop.catering()] == [31]
    pho, roll, rice, platter = shop.dishes
    assert roll.category == "Rolls"
    assert (pho.link, pho.photo, pho.popular) == ("/menu/pho-bo", f"{CDN}/pho-1200.jpg", True)
    assert pho.about == "Beef & rice noodle soup"
    assert (rice.link, rice.photo) == ("/menu/13", "")
    assert platter.link == "/catering/party-platter"
    assert [item.id for item in shop.promotions] == [1, 2]
    assert [item.title for item in shop.live_promotions(NOW)] == ["Pho Tuesday"]
    north, sorell = shop.stores
    assert (north.ordering, north.page) == (
        "https://northhobart.orders.example.com",
        "/stores/north-hobart",
    )
    assert sorell.page == "/stores/sorell"
    assert shop.site == SITE
    assert "/menu/pho-bo" in shop.pages
    assert "/vi/menu" not in shop.pages
    assert "/x" not in shop.pages


def test_sales_are_totals_only(paths: Paths, site: Website) -> None:
    connect_website(paths)
    shop, _ = read(paths)
    sales = {dish.id: (dish.sold_30, dish.sold_90, dish.requested_90) for dish in shop.dishes}
    # Test, wholesale, cancelled and old orders are not counted.
    assert sales == {11: (1, 4, 0), 12: (0, 0, 4), 13: (0, 0, 0), 31: (3, 3, 0)}
    assert shop.orders_counted == 4
    for table in ("orders", "archived_orders"):
        for query in site.asked(table):
            assert set(query["select"].split(",")) <= {
                "id",
                "status",
                "created_at",
                "archived_reason",
            }
            assert query["is_testing"] == "eq.false"
            assert query["order_type"] == "in.(delivery,pickup,catering)"
    for query in site.asked("order_items"):
        assert query["select"] == "order_id,product_id,quantity"
    saved = paths.shop.read_text(encoding="utf-8")
    for private in ("Jane", "jane@", "Secret St", "0400", "customisation", "price", "18.5"):
        assert private not in saved
    for key in (PUBLIC_KEY, SERVICE_KEY):
        assert key not in saved


def test_only_published_dishes_and_the_right_keys(paths: Paths, site: Website) -> None:
    connect_website(paths)
    read(paths)
    products = site.asked("products")
    assert {query["product_type"] for query in products} == {"eq.alacarte", "eq.catering"}
    for query in products:
        assert (query["is_published"], query["is_available"]) == ("eq.true", "eq.true")
    for table, _, key in site.queries:
        assert key == (
            SERVICE_KEY if table in ("orders", "archived_orders", "order_items") else PUBLIC_KEY
        )


def test_long_tables_are_read_a_page_at_a_time(
    paths: Paths, site: Website, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "PAGE_ROWS", 2)
    monkeypatch.setattr(module, "ID_BATCH", 3)
    connect_website(paths)
    shop, _ = read(paths)
    assert [dish.id for dish in shop.menu()] == [11, 12, 13]
    menu = [query for query in site.asked("products") if query["product_type"] == "eq.alacarte"]
    assert [query["offset"] for query in menu] == ["0", "2"]
    batches = [(query["order_id"], query["offset"]) for query in site.asked("order_items")]
    # The first three orders have five items, so three pages.
    assert batches == [
        ("in.(101,102,103)", "0"),
        ("in.(101,102,103)", "2"),
        ("in.(101,102,103)", "4"),
        ("in.(201)", "0"),
    ]
    assert shop.dish(11).sold_90 == 4


def test_without_the_secret_key_sales_are_skipped(paths: Paths, site: Website) -> None:
    connect_website(paths, service=False)
    shop, [warning] = read(paths)
    assert "SUPABASE_SERVICE_ROLE_KEY" in warning
    assert shop.orders_counted is None
    assert {dish.sold_90 for dish in shop.dishes} == {None}
    assert not [table for table, _, _ in site.queries if table in ("orders", "order_items")]


def test_keys_are_never_shown(paths: Paths, site: Website) -> None:
    paths.env_file.write_text(
        f"SUPABASE_URL={SUPABASE}\nSUPABASE_PUBLISHABLE_KEY=wrong-public\n"
        "SUPABASE_SERVICE_ROLE_KEY=wrong-secret\n",
        encoding="utf-8",
    )
    shop, [warning] = read(paths)
    assert shop is None
    assert "refused the key" in warning
    link = connection(paths, load_settings(paths))
    assert "wrong" not in f"{warning} {link!r}"

    # A wrong secret key costs only the sales totals.
    paths.env_file.write_text(
        f"SUPABASE_URL={SUPABASE}\nSUPABASE_PUBLISHABLE_KEY={PUBLIC_KEY}\n"
        "SUPABASE_SERVICE_ROLE_KEY=wrong-secret\n",
        encoding="utf-8",
    )
    shop, [warning] = read(paths, again=True)
    assert shop.menu()
    assert warning.startswith("Sales totals were not read.")
    assert "wrong-secret" not in warning

    site.database.side_effect = httpx.ConnectError(f"failed {PUBLIC_KEY}")
    with pytest.raises(ShopError) as error:
        module.read_shop(connection(paths, load_settings(paths)), now=NOW)
    assert str(error.value) == "Could not reach the website's database (ConnectError)."


def test_read_once_a_day(paths: Paths, site: Website) -> None:
    connect_website(paths)
    first, _ = read(paths)
    count = len(site.queries)
    again, warnings = shop_data(paths, load_settings(paths), now=NOW + timedelta(hours=20))
    assert (again, warnings, len(site.queries)) == (first, [], count)
    site.database.side_effect = lambda request: httpx.Response(500, json={"message": "down"})
    later, [warning] = shop_data(paths, load_settings(paths), now=NOW + timedelta(days=2))
    assert later == first
    assert "answered 500 when reading products: down" in warning
    assert "Using what was read on 2026-12-07" in warning
    assert load_shop(paths) == first


def test_the_website_settings_are_found(paths: Paths, site: Website) -> None:
    shop, [warning] = read(paths)
    assert shop is None
    assert "SUPABASE_URL" in warning
    assert site.queries == []
    paths.site_env.write_text(
        f"NEXT_PUBLIC_SUPABASE_URL={SUPABASE}\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY={PUBLIC_KEY}\n"
        "SUPABASE_SERVICE_ROLE_KEY=not-read-from-there\n",
        encoding="utf-8",
    )
    link = connection(paths, load_settings(paths))
    assert (link.url, link.public_key, link.service_key) == (SUPABASE, PUBLIC_KEY, None)
    paths.site_env.write_text(
        "NEXT_PUBLIC_SUPABASE_URL=http://shopdb.supabase.co\n"
        f"NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY={PUBLIC_KEY}\n",
        encoding="utf-8",
    )
    shop, [warning] = read(paths)
    assert "not a https:// address" in warning


def test_a_sitemap_that_cannot_be_read(paths: Paths, site: Website) -> None:
    connect_website(paths)
    site.sitemap.return_value = httpx.Response(404)
    shop, warnings = read(paths)
    assert any("sitemap.xml" in item for item in warnings)
    assert shop.pages == []
    assert shop.stores[0].page == ""
    # Without the list, any page of the site is allowed.
    assert shop.allows(f"{SITE}/menu/anything")


def test_dish_photos(paths: Paths, site: Website) -> None:
    connect_website(paths)
    shop, _ = read(paths)
    photo = dish_photo(paths, shop.dish(11))
    assert photo.size == (1200, 900)
    assert site.photos.calls.last.request.url == f"{CDN}/pho-1200.jpg"
    assert len(list(paths.shop_images.glob("11-*.jpg"))) == 1
    assert dish_photo(paths, shop.dish(11)).size == (1200, 900)
    assert site.photos.call_count == 1
    assert dish_photo(paths, shop.dish(13)) is None

    calls = site.photos.call_count
    for address in (
        "https://evil.example.com/a.jpg",
        "https://saigonexpress.com.au.evil.example.com/a.jpg",
        "http://cdn.saigonexpress.com.au/a.jpg",
    ):
        dish = Dish(id=50, kind="menu", name="x", link="/menu/x", photo=address)
        assert dish_photo(paths, dish) is None
    assert site.photos.call_count == calls

    site.photos.side_effect = lambda request: httpx.Response(
        200, text="<html>", headers={"content-type": "text/html"}
    )
    dish = Dish(id=51, kind="menu", name="x", link="/menu/x", photo=f"{CDN}/page.jpg")
    assert dish_photo(paths, dish) is None


def test_stores_and_links(paths: Paths, site: Website) -> None:
    connect_website(paths)
    shop, _ = read(paths)
    assert [store.id for store in shop.find_store("north hobart")] == [1]
    assert [store.id for store in shop.find_store("SGE North Hobart")] == [1]
    assert [store.id for store in shop.find_store("Sorell")] == [2]
    assert [store.id for store in shop.find_store("2")] == [2]
    assert shop.find_store("Saigon Express") == []
    assert shop.find_store("Launceston") == []
    for good in (
        f"{SITE}/menu/pho-bo",
        "https://www.saigonexpress.com.au/vi/menu/pho-bo/",
        "saigonexpress.com.au/catering",
        "https://sorell.orders.example.com/anything",
    ):
        assert shop.allows(good), good
    for bad in (
        f"{SITE}/menu/made-up",
        "https://ubereats.com/saigon",
        "javascript:alert(1)",
        "ftp://saigonexpress.com.au/menu",
    ):
        assert not shop.allows(bad), bad
