const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/searchItems.json');
const amazon = require('../lib/amazonDeals');
const { renderDealsPage } = require('../server');

const items = fixture.searchResult.items;
const HOUR = 60 * 60 * 1000;

test('keeps only new, in-stock buy-box offers with an Amazon-reported saving', () => {
    const asins = items.map(i => amazon.toDeal(i)).filter(Boolean).map(d => d.asin);
    assert.deepEqual(asins.sort(), ['0545162076', 'B0BADIMAGE', 'B0BIGSAVE1', 'B0VARIANT1']);
});

test('copies price, list price and saving from the API, never computes them', () => {
    const d = amazon.toDeal(items[0]);
    assert.equal(d.price, 59.49);
    assert.equal(d.was, 69.99);
    assert.equal(d.saved, 10.5);
    assert.equal(d.off, 15);
    assert.equal(d.wasLabel, 'List Price');
    assert.equal(d.badge, 'Limited time deal');
    assert.equal(d.url, items[0].detailPageURL);
});

test('drops images from hosts other than Amazon', () => {
    assert.equal(amazon.toDeal(items[7]).image, null);
    assert.match(amazon.toDeal(items[0]).image.url, /^https:\/\/m\.media-amazon\.com\//);
});

test('ranks by % off and $ saved, removes variants, marks top picks', () => {
    const [cat] = amazon.buildDealList([{ name: 'Test', items }]);
    // BIGSAVE1 is measured against Amazon's typical ("Was") price, so it beats
    // VARIANT1's bigger % off a list price.
    assert.deepEqual(cat.deals.map(d => d.asin), ['B0BIGSAVE1', 'B0VARIANT1', 'B0BADIMAGE']);
    // Only 3 deals site-wide, so all are in the top 10 and all are top picks.
    assert.deepEqual(cat.deals.map(d => d.top), [true, true, true]);
    assert.deepEqual(cat.deals.map(d => d.rank), [1, 2, 3]);
});

const byAsin = asin => items.find(i => i.asin === asin);
const clone = o => JSON.parse(JSON.stringify(o));

test('trust: rejects a brand with no manufacturer (private label)', () => {
    assert.equal(amazon.toDeal(byAsin('B0NOMAKER1')), null);
});

test('trust: rejects items outside the top 1,500 sellers, or with no sales rank', () => {
    assert.equal(amazon.toDeal(byAsin('B0LOWRANK1')), null);
    const noRank = clone(items[2]);
    delete noRank.browseNodeInfo;
    assert.equal(amazon.toDeal(noRank), null);
    const edge = clone(items[2]);
    edge.browseNodeInfo.websiteSalesRank.salesRank = 1500;
    assert.ok(amazon.toDeal(edge));
});

test('trust: rejects savings under 15%', () => {
    assert.equal(amazon.toDeal(byAsin('B0SMALLOFF')), null);
});

test('ranking: typical-price savings and Amazon deals rank above equal list-price ones', () => {
    const base = clone(items[2]);
    base.offersV2.listings[0].price.savingBasis.savingBasisType = 'LIST_PRICE';
    const was = clone(base); was.asin = was.parentASIN = 'WAS'; was.itemInfo.title.displayValue = 'Was price item';
    was.offersV2.listings[0].price.savingBasis.savingBasisType = 'WAS_PRICE';
    const deal = clone(base); deal.asin = deal.parentASIN = 'DEAL'; deal.itemInfo.title.displayValue = 'Deal item';
    deal.offersV2.listings[0].dealDetails = { accessType: 'ALL', badge: 'Limited time deal' };
    const plain = clone(base); plain.asin = plain.parentASIN = 'PLAIN'; plain.itemInfo.title.displayValue = 'Plain item';
    const [cat] = amazon.buildDealList([{ name: 'x', items: [plain, deal, was] }]);
    assert.deepEqual(cat.deals.map(d => d.asin), ['WAS', 'DEAL', 'PLAIN']);
    assert.equal(cat.deals[0].basis, 'WAS_PRICE');
});

test('trust checks are skipped, not fatal, if Amazon stops returning their data', () => {
    const bare = items.map(clone);
    bare.forEach(i => { delete i.browseNodeInfo; if (i.itemInfo) delete i.itemInfo.byLineInfo; });
    const [cat] = amazon.buildDealList([{ name: 'x', items: bare }]);
    // Without the trust data even the no-name items pass; the page still fills.
    assert.ok(cat.deals.some(d => d.asin === 'B0NOMAKER1'));
});

test('an item already listed in one category is not repeated in the next', () => {
    const cats = amazon.buildDealList([{ name: 'A', items }, { name: 'B', items }, { name: 'C', items: [] }]);
    assert.equal(cats.length, 1);
});

test('caps each category at 9 deals', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({
        ...items[2], asin: 'B' + i, parentASIN: 'P' + i,
        itemInfo: { title: { displayValue: 'Product number ' + i } },
    }));
    assert.equal(amazon.buildDealList([{ name: 'Many', items: many }])[0].deals.length, 9);
});

test('a saved list is shown only while under 24 hours old', () => {
    const now = Date.parse('2026-12-01T20:00:00Z');
    const doc = at => ({ fetchedAt: new Date(at).toISOString(), categories: [{ name: 'x', deals: [{}] }] });
    assert.equal(amazon.isFresh(doc(now - HOUR), now), true);
    assert.equal(amazon.isFresh(doc(now - 23.9 * HOUR), now), true);
    assert.equal(amazon.isFresh(doc(now - 24 * HOUR), now), false);
    assert.equal(amazon.isFresh(doc(now + 2 * HOUR), now), false);
    assert.equal(amazon.isFresh(null, now), false);
    assert.equal(amazon.isFresh({ fetchedAt: 'garbage', categories: [{ deals: [{}] }] }, now), false);
    assert.equal(amazon.isFresh({ fetchedAt: new Date(now).toISOString(), categories: [] }, now), false);
});

test('time stamp is Eastern time', () => {
    assert.equal(amazon.formatAsOf('2026-12-01T20:05:00Z'), '3:05 PM ET, Dec 1');
    assert.equal(amazon.formatAsOf('2026-07-04T03:30:00Z'), '11:30 PM ET, Jul 3');
    assert.equal(amazon.formatDay('2026-12-02T03:00:00Z'), 'December 1');
});

// A docs-shaped item with just the fields ranking looks at.
function mkItem(asin, { brand = 'Brand ' + asin, title = 'Product ' + asin, off = 30, price = 70, saved = 30, basis = 'LIST_PRICE', deal = false, rank = 100 } = {}) {
    const it = clone(items[2]);
    it.asin = it.parentASIN = asin;
    it.detailPageURL = 'https://www.amazon.com/dp/' + asin + '?tag=test-20';
    it.itemInfo.title.displayValue = title;
    it.itemInfo.byLineInfo.brand.displayValue = it.itemInfo.byLineInfo.manufacturer.displayValue = brand;
    it.browseNodeInfo.websiteSalesRank.salesRank = rank;
    const l = it.offersV2.listings[0];
    l.price.money.amount = price;
    l.price.savingBasis.money.amount = price + saved;
    l.price.savingBasis.savingBasisType = basis;
    l.price.savings = { money: { amount: saved, currency: 'USD' }, percentage: off };
    if (deal) l.dealDetails = { accessType: 'ALL', badge: 'Limited time deal' };
    return it;
}

test('score: a 65%-off cheap beauty item does not outrank 53% off Bose or 50% off Beats', () => {
    const [cat] = amazon.buildDealList([{ name: 'x', items: [
        mkItem('SERUM', { brand: 'Dr.Melaxin', off: 65, price: 13.73, saved: 25.5, deal: true, rank: 64 }),
        mkItem('BOSE', { brand: 'Bose', off: 53, price: 169, saved: 190, rank: 23 }),
        mkItem('BEATS', { brand: 'Beats', off: 50, price: 199.99, saved: 150.99, basis: 'WAS_PRICE', rank: 11 }),
    ] }]);
    const order = cat.deals.slice().sort((a, b) => b.score - a.score).map(d => d.asin);
    assert.deepEqual(order, ['BEATS', 'BOSE', 'SERUM']);
    assert.ok(cat.deals.every(d => typeof d.score === 'number' && Number.isInteger(d.rank)));
});

test('score: better sales rank, typical-price basis and deal badge each add points', () => {
    const s = o => amazon.buildDealList([{ name: 'x', items: [mkItem('A', o)] }])[0].deals[0].score;
    assert.ok(s({ rank: 1 }) > s({ rank: 1000 }));
    assert.ok(s({ basis: 'WAS_PRICE' }) > s({}));
    assert.ok(s({ deal: true }) > s({}));
    assert.equal(s({ off: 80 }), s({ off: 50 }));      // discount depth capped at 50%
});

test('variety: top 10 has at most 2 per category and one per brand', () => {
    const results = ['Tech', 'Home', 'Kitchen', 'Beauty', 'Toys', 'Clothing'].map((cat, ci) => ({
        name: cat,
        // Tech is strongest; every Tech item is the same brand.
        items: Array.from({ length: 6 }, (_, i) => mkItem(cat + i, { brand: cat === 'Tech' ? 'Beats' : cat + ' brand ' + i, off: 50 - ci * 5 - i, saved: 100 - ci * 10 })),
    }));
    const cats = amazon.buildDealList(results);
    const all = cats.flatMap(c => c.deals.map(d => ({ ...d, cat: c.name }))).sort((a, b) => a.rank - b.rank);
    assert.deepEqual(all.map(d => d.rank), all.map((_, i) => i + 1));      // 1..N, no gaps
    const top10 = all.slice(0, 10);
    for (const c of new Set(top10.map(d => d.cat))) assert.ok(top10.filter(d => d.cat === c).length <= 2, c);
    assert.equal(top10.filter(d => d.brand === 'Beats').length, 1);
    assert.ok(top10.every(d => d.top), 'top 10 are all top picks');
    // Beyond the top 10, plain score order resumes.
    const rest = all.slice(10);
    rest.slice(1).forEach((d, i) => assert.ok(rest[i].score >= d.score));
});

test('ranking is stable: same input, same order, ties broken by ASIN', () => {
    const input = () => [{ name: 'A', items: [mkItem('Z1'), mkItem('A1'), mkItem('M1')] }, { name: 'B', items: [mkItem('B1'), mkItem('B2', { off: 40 })] }];
    const order = cats => cats.flatMap(c => c.deals).sort((a, b) => a.rank - b.rank).map(d => d.asin + ':' + d.rank);
    const first = order(amazon.buildDealList(input()));
    assert.deepEqual(order(amazon.buildDealList(input())), first);
    assert.deepEqual(order(amazon.buildDealList(input().reverse())).map(s => s.split(':')[0]), first.map(s => s.split(':')[0]));
});

function freshDoc() {
    return { fetchedAt: '2026-12-01T20:05:00.000Z', categories: amazon.buildDealList([{ name: 'TVs & home theater', items }]) };
}

test('cards carry the sponsored rel, time stamp and escaped names', () => {
    const html = renderDealsPage(freshDoc());
    const cards = html.match(/<li class="deal[^]*?<\/li>/g);
    assert.equal(cards.length, 3);         // one grid, every deal once
    for (const c of cards) {
        assert.match(c, /rel="sponsored noopener"/);
        assert.doesNotMatch(c, /noreferrer/);
        assert.match(c, /<span class="deal-price">.*<span class="now">\$[\d.,]+<\/span>/);
        assert.match(c, /<span class="deal-meta"><span class="asof">as of 3:05 PM ET<span class="asof-day">, Dec 1<\/span><\/span><\/span>/);
        assert.match(c, /data-num="\d+" data-asin="\w+" data-price="[\d.]+" data-off="\d+" data-saved="\d+" data-store="Amazon"/);
        for (const [, href] of c.matchAll(/href="([^"]+)"/g)) {
            assert.ok(href.startsWith('https://www.amazon.com/') || href.startsWith('/assets/icons.svg#'), href);
        }
        for (const [, src] of c.matchAll(/<img src="([^"]+)"/g)) assert.match(src, /^https:\/\/m\.media-amazon\.com\//);
    }
    assert.match(html, /Big &lt;TV&gt; &amp; &quot;Sound&quot; 65&quot; 4K/);
    assert.doesNotMatch(html, /<TV>/);
    assert.match(html, /<use href="\/assets\/icons\.svg#star"\/>/);
    for (const c of cards) assert.doesNotMatch(c, /[★♥]/);
    assert.match(html, /Prices and availability are accurate as of 3:05 PM ET, Dec 1 and are subject to change/);
});

test('the grid and the home rack follow the site-wide rank when the list has one', () => {
    const doc = freshDoc();
    const deals = doc.categories[0].deals;
    deals.forEach((d, i) => { d.rank = deals.length - i; d.price = 100; });      // reverse the saved order; nothing cheap
    const want = deals.slice().sort((a, b) => a.rank - b.rank).map(d => d.asin);
    const order = h => [...h.matchAll(/data-num="(\d+)" data-asin="(\w+)"/g)].map(m => [Number(m[1]), m[2]]);
    const grid = order(renderDealsPage(doc));
    assert.deepEqual(grid.map(x => x[1]), want);
    assert.deepEqual(grid.map(x => x[0]), want.map((_, i) => i + 1));
    assert.deepEqual(order(renderDealsPage(doc, { topOnly: true }).cards).map(x => x[1]), want.slice(0, 6));
});

test('the home rack leads with cheap, deeply discounted deals, two per category at most', () => {
    const doc = freshDoc();
    const one = doc.categories[0].deals[0];
    const deals = [1, 2, 3, 4, 5].map(i => Object.assign({}, one, { asin: 'B0TEST000' + i }));
    doc.categories = [{ name: doc.categories[0].name, deals }];
    deals.forEach((d, i) => { d.rank = i + 1; d.price = 100; d.off = 50; });
    const cheap = deals.slice(-3);                       // the three worst-ranked are the impulse buys
    cheap.forEach(d => { d.price = 19.99; });
    const got = [...renderDealsPage(doc, { topOnly: true }).cards.matchAll(/data-asin="(\w+)"/g)].map(m => m[1]);
    assert.deepEqual(got.slice(0, 2), cheap.slice(0, 2).map(d => d.asin));   // third is over the category cap
    assert.equal(got[2], deals[0].asin);                                     // then the best overall
    assert.equal(got.length, Math.min(6, deals.length));
});

test('a link that is not Amazon\'s never reaches the page', () => {
    const doc = freshDoc();
    doc.categories[0].deals[0].url = 'javascript:alert(1)';
    const html = renderDealsPage(doc);
    assert.doesNotMatch(html, /javascript:/);
});

test('fallback page has no prices, no product images, and links to the storefront', () => {
    const html = renderDealsPage(null);
    assert.doesNotMatch(html, /class="deal-price"|class="now"|<img[^>]+media-amazon/);
    assert.doesNotMatch(html, /class="deal[ "]/);      // no cards at all
    assert.match(html, /href="https:\/\/www\.amazon\.com\/shop\/jeffrossen" target="_blank" rel="sponsored noopener"/);
    for (const c of amazon.CATEGORIES) assert.ok(html.includes(c.name.replace(/&/g, '&amp;')), c.name);
    const home = renderDealsPage(null, { topOnly: true });
    assert.doesNotMatch(home.cards, /\$\d|<img/);
    assert.match(home.cards, /rel="sponsored noopener"/);
});

test('refresh: token once, throttled calls, backs off on 429, saves the time', async () => {
    Object.assign(process.env, { AMAZON_CREDENTIAL_ID: 'id', AMAZON_CREDENTIAL_SECRET: 's', AMAZON_PARTNER_TAG: 'test-20' });
    amazon._resetToken();
    const calls = [], sleeps = [];
    let throttled = false;
    const fakeFetch = async (url, init) => {
        calls.push(url);
        const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
        if (url === 'https://api.amazon.com/auth/o2/token') {
            assert.equal(JSON.parse(init.body).scope, 'creatorsapi::default');
            return json(200, { access_token: 'tok', expires_in: 3600 });
        }
        assert.equal(url, 'https://creatorsapi.amazon/catalog/v1/searchItems');
        assert.equal(init.headers.Authorization, 'Bearer tok');
        assert.equal(init.headers['x-marketplace'], 'www.amazon.com');
        const body = JSON.parse(init.body);
        assert.equal(body.partnerTag, 'test-20');
        assert.equal(body.marketplace, 'www.amazon.com');
        assert.equal(body.minReviewsRating, 4);
        assert.ok(body.resources.includes('itemInfo.byLineInfo') && body.resources.includes('browseNodeInfo.websiteSalesRank'));
        if (!throttled) { throttled = true; return json(429, { type: 'ThrottleException' }); }
        return json(200, fixture);
    };
    const doc = await amazon.refresh({ fetch: fakeFetch, sleep: async ms => { sleeps.push(ms); }, now: Date.parse('2026-12-01T20:05:00Z') });
    assert.equal(doc.fetchedAt, '2026-12-01T20:05:00.000Z');
    assert.equal(calls.filter(u => u.includes('/auth/')).length, 1);
    assert.ok(sleeps.includes(2000), 'backed off after 429');
    assert.ok(sleeps.filter(ms => ms === 1100).length >= 10, 'spaced calls a second apart');
    assert.equal(doc.categories.length, 1);     // the fixture's items all land in the first category
    assert.ok(amazon.isFresh(doc, Date.parse('2026-12-01T21:00:00Z')));
});

test('refresh refuses to run without credentials', async () => {
    delete process.env.AMAZON_CREDENTIAL_ID;
    await assert.rejects(amazon.refresh({ fetch: () => assert.fail('no network') }), { code: 'not_configured' });
});
