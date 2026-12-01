// Today's Amazon deals, built from the Creators API (PA-API 5's replacement).
//
// Amazon's Associates policies only allow prices, savings and product images on
// the page when they come from the API and are under 24 hours old. So a cron job
// rebuilds the list every hour (refresh), saves it through lib/storage, and the
// pages only ever read that saved copy. Nothing here runs during a page request.
//
// Docs: https://affiliate-program.amazon.com/creatorsapi/docs/en-us/introduction

const API = 'https://creatorsapi.amazon/catalog/v1/';
const MARKETPLACE = 'www.amazon.com';
// The credential version decides which Login with Amazon endpoint issues tokens.
const TOKEN_URLS = {
    '3.1': 'https://api.amazon.com/auth/o2/token',      // North America
    '3.2': 'https://api.amazon.co.uk/auth/o2/token',    // Europe
    '3.3': 'https://api.amazon.co.jp/auth/o2/token',    // Far East
};
const MAX_AGE = 24 * 60 * 60 * 1000;     // Amazon's cap on showing cached API data
const STOREFRONT = 'https://www.amazon.com/shop/jeffrossen';
// Only links and images that are plainly Amazon's ever reach the page.
const AMAZON_URL = /^https:\/\/www\.amazon\.com\//;
const AMAZON_IMG = /^https:\/\/(m\.media-amazon\.com|images-na\.ssl-images-amazon\.com)\//;

// One SearchItems call per keyword. New accounts get 1 request a second and
// 8,640 a day; 17 calls an hour is about 410 a day.
const CATEGORIES = [
    { name: 'Smart home & tech', searchIndex: 'Electronics', keywords: ['smart home', 'tablet'] },
    { name: 'TVs & home theater', searchIndex: 'Electronics', keywords: ['4K TV', 'soundbar'] },
    { name: 'Headphones & speakers', searchIndex: 'Electronics', keywords: ['headphones', 'bluetooth speaker'] },
    { name: 'Small appliances', searchIndex: 'HomeAndKitchen', keywords: ['air fryer', 'coffee maker', 'vacuum'] },
    { name: 'Home', searchIndex: 'HomeAndKitchen', keywords: ['bedding', 'cookware'] },
    { name: 'Beauty & personal care', searchIndex: 'Beauty', keywords: ['skin care', 'hair tool'] },
    { name: 'Clothing & footwear', searchIndex: 'Fashion', keywords: ['sneakers', 'jeans'] },     // generic "clothing" searches return mostly private-label brands
    { name: 'Toys & games', searchIndex: 'ToysAndGames', keywords: ['toys', 'board games'] },
];
const PER_CATEGORY = 9;     // 8 categories x 9 = at most 72 deals
const TOP_PER_CATEGORY = 2;
const RESOURCES = [
    'images.primary.large', 'itemInfo.title', 'itemInfo.byLineInfo', 'browseNodeInfo.websiteSalesRank', 'parentASIN',
    'offersV2.listings.availability', 'offersV2.listings.condition', 'offersV2.listings.dealDetails',
    'offersV2.listings.isBuyBoxWinner', 'offersV2.listings.price',
];

function config() {
    const env = process.env;
    if (!env.AMAZON_CREDENTIAL_ID || !env.AMAZON_CREDENTIAL_SECRET || !env.AMAZON_PARTNER_TAG) return null;
    return {
        id: env.AMAZON_CREDENTIAL_ID,
        secret: env.AMAZON_CREDENTIAL_SECRET,
        version: env.AMAZON_CREDENTIAL_VERSION || '3.1',
        tag: env.AMAZON_PARTNER_TAG,
    };
}

// Tokens last an hour; asking for one per call gets throttled.
let token = null;   // { value, until }
async function getToken(cfg, fetchFn) {
    if (token && Date.now() < token.until) return token.value;
    const url = TOKEN_URLS[cfg.version];
    if (!url) throw new Error('unsupported credential version ' + cfg.version + ' (expected 3.1, 3.2 or 3.3)');
    const r = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credentials', client_id: cfg.id, client_secret: cfg.secret, scope: 'creatorsapi::default' }),
        signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('token request failed: HTTP ' + r.status);
    const j = await r.json();
    token = { value: j.access_token, until: Date.now() + ((j.expires_in || 3600) - 120) * 1000 };
    return token.value;
}

// Retries throttling and server errors with backoff, and an expired token once.
async function call(op, body, ctx) {
    for (let attempt = 0; ; attempt++) {
        const r = await ctx.fetch(API + op, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + await getToken(ctx.cfg, ctx.fetch), 'Content-Type': 'application/json', 'x-marketplace': MARKETPLACE },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10000),
        });
        if (r.ok) return r.json();
        const j = await r.json().catch(() => ({}));
        if (r.status === 401 && attempt === 0) { token = null; continue; }
        if ((r.status === 429 || r.status >= 500) && attempt < 2) {
            await ctx.sleep((Number(j.retryAfterSeconds) || 2 * 2 ** attempt) * 1000);
            continue;
        }
        throw new Error(`${op}: HTTP ${r.status} ${j.reason || j.type || ''}`.trim());
    }
}

// Trust: this is a consumer-watchdog site, and the riskiest "deals" are
// no-name sellers discounting from an inflated list price. The API has no
// review counts, so we lean on what it does return: the search only asks for
// items rated 4+ (minReviewsRating), and an item must name both a brand and a
// manufacturer and be a top seller in its Amazon category. Private-label
// apparel tends to omit the manufacturer; churned-out brands rarely rank.
const MAX_SALES_RANK = 1500;
const MIN_OFF = 15;     // smaller savings aren't "best deals"
const salesRank = item => Number(item.browseNodeInfo && item.browseNodeInfo.websiteSalesRank && item.browseNodeInfo.websiteSalesRank.salesRank) || 0;
const byLine = item => (item.itemInfo && item.itemInfo.byLineInfo) || null;

// An API item becomes a deal only when Amazon itself reports a current saving
// on the featured (buy box) offer, new and in stock. Every number shown on the
// page is copied from the response, never worked out here.
// rules: which trust checks to apply (a check is skipped if Amazon stops
// returning its data altogether, rather than emptying the page).
function toDeal(item, rules = { maker: true, rank: true }) {
    if (rules.maker) {
        const by = byLine(item);
        if (!by || !by.brand || !by.brand.displayValue || !by.manufacturer) return null;
    }
    if (rules.rank) {
        const rank = salesRank(item);
        if (!(rank > 0 && rank <= MAX_SALES_RANK)) return null;
    }
    const listings = (item.offersV2 && item.offersV2.listings) || [];
    const l = listings.find(x => x.isBuyBoxWinner);
    if (!l || l.violatesMAP) return null;
    if (!l.availability || !['IN_STOCK', 'IN_STOCK_SCARCE'].includes(l.availability.type)) return null;
    if (!l.condition || l.condition.value !== 'New') return null;
    const p = l.price || {};
    const price = p.money && p.money.currency === 'USD' ? Number(p.money.amount) : 0;
    const was = p.savingBasis && p.savingBasis.money ? Number(p.savingBasis.money.amount) : 0;
    const saved = p.savings && p.savings.money ? Number(p.savings.money.amount) : 0;
    const off = p.savings ? Number(p.savings.percentage) : 0;
    if (!(price > 0 && was > price && saved > 0 && off >= MIN_OFF)) return null;
    const title = item.itemInfo && item.itemInfo.title && item.itemInfo.title.displayValue;
    if (!title || !AMAZON_URL.test(item.detailPageURL || '')) return null;
    const img = item.images && item.images.primary && item.images.primary.large;
    const by = byLine(item);
    return {
        asin: item.asin,
        parent: item.parentASIN || item.asin,
        brand: (by && by.brand && by.brand.displayValue) || '',
        name: title,
        url: item.detailPageURL,
        image: img && AMAZON_IMG.test(img.url || '') ? { url: img.url, width: img.width, height: img.height } : null,
        price, was, saved, off,
        wasLabel: p.savingBasis.savingBasisTypeLabel || '',
        // WAS_PRICE is Amazon's own "Typical price" (what it actually sold
        // for); LIST_PRICE is the manufacturer's, which can be inflated.
        basis: p.savingBasis.savingBasisType || '',
        deal: !!l.dealDetails,
        badge: (l.dealDetails && l.dealDetails.badge) || '',
        salesRank: salesRank(item) || null,
    };
}

// What "best deal" means here, for a consumer-watchdog brand:
//   - depth of discount, but only up to 50%: past that a "saving" is more
//     often an inflated list price than a real bargain;
//   - dollars saved (log scale): $190 off headphones beats $25 off a serum;
//   - +15 when the saving is against Amazon's own typical price, not a list price;
//   - +10 for an Amazon-run deal (limited time deal etc.);
//   - up to +15 for popularity: #1 in its Amazon category gets it all, falling
//     to nothing at the 1,500 cut-off the trust filter uses.
function score(d) {
    const pop = d.salesRank ? 15 * Math.max(0, 1 - Math.log10(d.salesRank) / Math.log10(MAX_SALES_RANK)) : 0;
    const s = Math.min(d.off, 50) + 20 * Math.log10(1 + d.saved) +
        (d.basis === 'WAS_PRICE' ? 15 : 0) + (d.deal ? 10 : 0) + pop;
    return Math.round(s * 10) / 10;
}
// Highest score first; ASIN breaks ties so the same input always gives the same order.
const byScore = (a, b) => b.score - a.score || (a.asin < b.asin ? -1 : a.asin > b.asin ? 1 : 0);

// The first row a visitor sees should span the store: in the top 10, at most
// 2 per category and one per brand (so not two Beats headphones side by side).
// If the day's list is too narrow to fill 10 that way, score order fills the rest.
const VARIETY_TOP = 10, VARIETY_PER_CATEGORY = 2;
function rankSiteWide(categories) {
    const pool = categories.flatMap(c => c.deals.map(d => ({ d, cat: c.name }))).sort((a, b) => byScore(a.d, b.d));
    const head = [], rest = [];
    for (const x of pool) {
        const brand = x.d.brand.toLowerCase();
        const ok = head.length < VARIETY_TOP &&
            head.filter(h => h.cat === x.cat).length < VARIETY_PER_CATEGORY &&
            !head.some(h => (brand && h.d.brand.toLowerCase() === brand) || titleKey(h.d.name) === titleKey(x.d.name));
        (ok ? head : rest).push(x);
    }
    head.concat(rest).forEach((x, i) => { x.d.rank = i + 1; });
}

// Same product in another colour or size: same parent ASIN, or a title that
// only differs after the first few words.
const titleKey = s => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).slice(0, 6).join(' ');

// results: [{ name, items: [API items] }] in category order.
function buildDealList(results) {
    const all = results.flatMap(r => r.items);
    const rules = { maker: all.some(byLine), rank: all.some(salesRank) };
    if (all.length && !(rules.maker && rules.rank)) console.warn('[amazon] trust data missing from the API; skipping', rules);
    const seen = new Set();
    const categories = [];
    for (const r of results) {
        const deals = [];
        const candidates = r.items.map(i => toDeal(i, rules)).filter(Boolean);
        candidates.forEach(d => { d.score = score(d); });
        for (const d of candidates.sort(byScore)) {
            const keys = ['p:' + d.parent, 't:' + titleKey(d.name)];
            if (keys.some(k => seen.has(k))) continue;
            keys.forEach(k => seen.add(k));
            deals.push(d);
            if (deals.length === PER_CATEGORY) break;
        }
        if (deals.length) categories.push({ name: r.name, deals });
    }
    // Every deal gets a site-wide rank (1 = best) for the single grid; a top
    // pick is the best 2 in its category or anything in the site-wide top 10.
    rankSiteWide(categories);
    for (const c of categories) {
        c.deals.sort((a, b) => a.rank - b.rank);
        c.deals.forEach((d, i) => { d.top = i < TOP_PER_CATEGORY || d.rank <= VARIETY_TOP; });
    }
    return categories;
}

// Rebuilds the list. Throws when nothing usable came back, so the caller keeps
// the previous (still under 24h) copy instead of saving an empty one.
async function refresh(opts = {}) {
    const cfg = config();
    if (!cfg) {
        const err = new Error('Amazon Creators API credentials are not set');
        err.code = 'not_configured';
        throw err;
    }
    const ctx = { cfg, fetch: opts.fetch || fetch, sleep: opts.sleep || (ms => new Promise(r => setTimeout(r, ms))) };
    const started = Date.now();
    const results = [];
    let calls = 0, failures = 0, lastError = null;
    for (const c of CATEGORIES) {
        const items = [];
        for (const keywords of c.keywords) {
            // Stay well inside the function's time limit; a short list beats none.
            if (Date.now() - started > 45000) break;
            if (calls++) await ctx.sleep(1100);     // 1 request a second
            try {
                const j = await call('searchItems', {
                    partnerTag: cfg.tag, marketplace: MARKETPLACE, searchIndex: c.searchIndex, keywords,
                    itemCount: 10, condition: 'New', deliveryFlags: ['FulfilledByAmazon'], minSavingPercent: 10,
                    minReviewsRating: 4, resources: RESOURCES,
                }, ctx);
                items.push(...((j.searchResult && j.searchResult.items) || []));
            } catch (e) {
                failures++;
                lastError = e;
                console.warn('[amazon] ' + c.name + ' / ' + keywords + ': ' + e.message);
            }
        }
        results.push({ name: c.name, items });
    }
    if (calls && failures === calls) throw lastError;
    const categories = buildDealList(results);
    if (!categories.length) throw new Error('no qualifying deals returned');
    return { fetchedAt: new Date(opts.now || Date.now()).toISOString(), categories };
}

// A saved list may be shown only while it is under 24 hours old.
function isFresh(doc, now = Date.now()) {
    if (!doc || !Array.isArray(doc.categories) || !doc.categories.some(c => c.deals && c.deals.length)) return false;
    const age = now - Date.parse(doc.fetchedAt);
    return age >= -5 * 60 * 1000 && age < MAX_AGE;      // small allowance for clock skew
}

// "3:05 PM ET, Dec 1" — the time stamp Amazon requires next to each price.
function formatAsOf(iso) {
    const d = new Date(iso);
    const time = d.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
    const day = d.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
    return (time + ' ET, ' + day).replace(/\s/g, ' ');
}
const formatDay = iso => new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'long', day: 'numeric' });

module.exports = {
    refresh, buildDealList, toDeal, isFresh, formatAsOf, formatDay,
    CATEGORIES, STOREFRONT, AMAZON_URL, AMAZON_IMG,
    _resetToken: () => { token = null; },
};
