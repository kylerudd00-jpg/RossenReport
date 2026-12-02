const express = require('express');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');

const { getScamFeed } = require('./lib/scamFeed');
const storage = require('./lib/storage');
const amazonDeals = require('./lib/amazonDeals');

const app  = express();
app.disable('x-powered-by');   // don't advertise the framework
const PORT = process.env.PORT || 3000;

// Where content actually lives is lib/storage's problem: disk in development,
// Vercel Blob in production when a store is configured. Vercel's filesystem is
// read-only and disposable, which is why writes cannot simply go to db/*.json.

const DEFAULT_CONTENT = {
    hero: {
        eyebrow: 'This week',
        taglineLine1: 'Jeff Rossen tracks down the deals worth your money, plus the recalls and scams to watch for. Free.',
        taglineLine2: '',
        // The stat band was cut in the Nov 2026 redesign. Kept as an empty list
        // because the control board's save endpoint still sends the field.
        stats: [],
    },
    about: {
        quote: "I'll save you money by revealing the best deals, and exposing the worst scams, the stories that actually matter to your life.",
        // Printed as the receipt in the About section: label on the left, num on
        // the right. A label containing "subscriber" picks up the live YouTube count.
        credentials: [
            { num: '2001', label: 'WABC-TV New York' },
            { num: '2008-19', label: 'NBC News / TODAY' },
            { num: '2019-24', label: 'Hearst Television' },
            { num: '2017', label: 'Book: Rossen to the Rescue' },
            { num: '773K', label: 'YouTube subscribers' },
        ],
    },
    // Testimonials were cut in the Nov 2026 redesign (none could be verified).
    testimonials: [],

    // Order the sections appear in on the homepage. The server rebuilds
    // index.html to match, so DOM order always equals visual order — using CSS
    // `order` instead would leave keyboard and screen-reader users navigating a
    // different sequence from the one everyone else sees.
    // 'home' is deliberately absent: the hero is always first.
    sectionOrder: ['deals', 'subscribe', 'latest', 'alerts', 'about', 'follow'],

    // 'auto' tracks the newest upload on the channel. 'manual' pins a specific
    // video, for when the newest upload isn't the one to lead with.
    // posterUrl overrides the YouTube thumbnail for the hero image only. YouTube
    // caps maxresdefault at 1280x720, which is 1.82x upscaled at the size this is
    // drawn on a 2x display — there is no higher thumbnail to ask for, so the only
    // way to a sharp hero is to supply the image.
    featuredVideo: { mode: 'auto', videoId: '', posterUrl: '' },

    socialLinks: {
        featured: {
            name: 'YouTube', handle: '@RossenReports',
            desc: 'New episodes Monday, Wednesday, Thursday and Friday. Subscribe for alerts.',
            url: 'https://www.youtube.com/@RossenReports',
        },
        links: [
            { name: 'Instagram', handle: '@jeffrossen', url: 'https://www.instagram.com/jeffrossen/', icon: 'fab fa-instagram', color: '#e1306c' },
            { name: 'TikTok', handle: '@rossen.reports', url: 'https://www.tiktok.com/@rossen.reports', icon: 'fab fa-tiktok', color: '#ff0050' },
            { name: 'Facebook', handle: '@rossenreports', url: 'https://www.facebook.com/rossenreports', icon: 'fab fa-facebook-f', color: '#1877f2' },
            { name: 'X / Twitter', handle: '@jeffrossen', url: 'https://x.com/jeffrossen', icon: 'fab fa-x-twitter', color: '#ffffff' },
            { name: 'Substack', handle: 'Rossen Reports Newsletter', url: 'https://rossenreports.substack.com/', icon: 'fas fa-newspaper', color: '#ff6719' },
            { name: 'Podcast', handle: 'Rossen Reports on Apple Podcasts', url: 'https://podcasts.apple.com/us/podcast/rossen-reports/id1861532501', icon: 'fas fa-podcast', color: '#fc3c44' },
            // #3f9ae0 rather than LinkedIn's #0a66c2: the brand blue is 2.58:1 on
            // the card's hover background, under the 3:1 needed for a UI element.
            { name: 'LinkedIn', handle: 'Jeff Rossen — Rossen Media', url: 'https://www.linkedin.com/in/jeffrossen/', icon: 'fab fa-linkedin-in', color: '#3f9ae0' },
        ],
    },

    shopLinks: [
        { platform: 'Amazon', name: "Jeff's Amazon Shop", desc: "Hand-picked products, deals, and recommendations straight from Jeff's consumer investigations.", url: 'https://www.amazon.com/shop/jeffrossen' },
        { platform: 'Walmart', name: 'Walmart Storefront', desc: "Jeff's curated Walmart picks — quality products at prices that actually make sense.", url: 'https://www.walmart.com/creator/storefront?creator=rossenreports' },
    ],
};

// ships hardcoded so a fresh clone (db/ is gitignored) still renders the site
// correctly before anyone has used the admin editor to change anything.
const DEFAULT_DEALS = [
    // Shown as the "Shop with Jeff" line under the deals rack: short store names.
    { icon: 'fa-amazon', category: 'Storefront', name: 'Amazon', desc: "Jeff's Amazon picks",
      href: 'https://www.amazon.com/shop/jeffrossen', cta: 'Shop' },
    { icon: 'fa-store', category: 'Storefront', name: 'Walmart', desc: "Everyday essentials",
      href: 'https://www.walmart.com/creator/storefront?creator=rossenreports', cta: 'Shop' },
];

// Named documents, not file paths — lib/storage picks disk or Blob per environment.
const DOC = { deals: 'deals', content: 'content', amazonDeals: 'amazon-deals' };

const readDB  = (doc, fallback) => storage.read(doc, fallback !== undefined ? fallback : []);

// Storage is async now. Express 4 does not forward a rejected promise to the
// error middleware, so handlers are wrapped instead of relying on the
// synchronous throw that the old filesystem writes used.
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ── MIDDLEWARE ──

// ── CDN CACHING ──
// Every request on Vercel runs this function, so without these headers each
// visitor re-ran it for the page, every image and every feed. s-maxage lets
// Vercel's CDN answer repeat requests itself; a new deploy clears that cache.
// Pages and the editable content refresh within a minute; feeds within five.
const PAGE_CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=600';
const PUBLIC_API_CACHE = {
    '/api/content': PAGE_CACHE,
    '/api/deals': PAGE_CACHE,
    '/api/youtube': 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600',
    '/api/scams': 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600',
    '/api/stats': 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600',
};
app.use((req, res, next) => {
    if (req.method === 'GET' && PUBLIC_API_CACHE[req.path]) res.set('Cache-Control', PUBLIC_API_CACHE[req.path]);
    next();
});

// Security headers on every response. The CSP lists every origin the pages
// load from; inline scripts and styles are allowed because the pages are built
// from them. Adding a new third-party script, font or embed means adding it here.
const CSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "frame-src https://www.youtube-nocookie.com",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
].join('; ');
app.use((req, res, next) => {
    res.set({
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-Frame-Options': 'SAMEORIGIN',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    next();
});

// Server internals are bundled next to the public files, so express.static
// would hand them out. Instead of blocking known names (which encoded paths
// like /%73erver.js slipped past), static files are served only from an
// allowlist, checked on the decoded, normalised path the file server sees.
const PUBLIC_FILE = /^\/(?:[\w.-]+\.(?:html|png|jpe?g|webp)|jeff\/[\w.-]+\.(?:js|css|json|webp))$/;
function isPublicFile(rawPath) {
    let p;
    try { p = path.posix.normalize(decodeURIComponent(rawPath)); } catch (_) { return false; }
    return PUBLIC_FILE.test(p) && !p.includes('..');
}

// Browsers re-check styles, scripts and images on each visit (a cheap "not
// modified" reply); the CDN keeps them a day. Letting browsers hold them for an
// hour meant a new page could load with the old stylesheet and break.
const STATIC_CACHE = 'public, max-age=0, s-maxage=86400, stale-while-revalidate=86400';

// ── public/: shared CSS, icons and scripts ──
// On Vercel the CDN serves this folder itself, before any request reaches this
// function. This line is what serves it in local development.
app.use(express.static(path.join(__dirname, 'public'), {
    index: false, dotfiles: 'deny',
    setHeaders: res => res.setHeader('Cache-Control', STATIC_CACHE),
}));

// ── robots.txt, sitemap, favicon ──
// Served from code because the function bundle only includes html/png/jpg.
const SITE = 'https://www.rossenreports.com';
app.get('/robots.txt', (req, res) => {
    res.type('text/plain').set('Cache-Control', 'public, max-age=3600, s-maxage=86400')
        .send(`User-agent: *\nDisallow: /api/\nSitemap: ${SITE}/sitemap.xml\n`);
});
app.get('/sitemap.xml', (req, res) => {
    res.type('application/xml').set('Cache-Control', 'public, max-age=3600, s-maxage=86400')
        .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>${SITE}/</loc><changefreq>daily</changefreq></url>\n<url><loc>${SITE}/deals</loc><changefreq>daily</changefreq><priority>1.0</priority></url>\n<url><loc>${SITE}/privacy</loc><changefreq>yearly</changefreq></url>\n</urlset>\n`);
});
// Browsers ask for /favicon.ico on their own; without this every visit 404s through the function.
app.get('/favicon.ico', (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400, s-maxage=604800').type('image/png').sendFile(path.join(__dirname, 'public', 'favicon-32.png'));
});

// Friendly 404 in the site's look, pointing people at the deals. Cached
// briefly so scanners probing random paths mostly hit the CDN.
function notFound(req, res) {
    res.status(404).set('Cache-Control', 'public, max-age=0, s-maxage=300').type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found | Rossen Reports</title><meta name="robots" content="noindex"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f2f2f5;color:#0a0f1a;font:400 1.0625rem/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;padding:16px}main{max-width:440px;background:#fff;border-radius:16px;padding:32px 24px;text-align:center;box-shadow:0 1px 1px #0b2c6b0d,0 6px 12px #0b2c6b12}img{height:44px;width:auto}h1{font-size:1.75rem;margin:16px 0 8px}p{margin:0 0 24px;color:#4a4f58}a.btn{display:inline-flex;align-items:center;min-height:52px;padding:0 24px;border-radius:16px;background:#ffd100;color:#0b2c6b;font-weight:600;text-decoration:none}a.home{display:block;margin-top:16px;color:#0a58c1}:focus-visible{outline:3px solid #0a58c1;outline-offset:2px}</style></head><body><main><img src="/rossenlogo-trim.png" alt="Rossen Reports" width="73" height="44"><h1>Page not found</h1><p>That page doesn’t exist, but Jeff’s deals do.</p><a class="btn" href="/deals">See Jeff’s deals</a><a class="home" href="/">Go to the home page</a></main></body></html>`);
}

// ── HOMEPAGE: sections reordered server-side ──
// Reordering here rather than in the browser keeps DOM order identical to
// visual order. Doing it with CSS `order` would be far less code but would
// leave keyboard and screen-reader users moving through the page in a
// different sequence from the one shown, which is a WCAG 1.3.2 failure.
const INDEX_PATH = path.join(__dirname, 'index.html');

function reorderSections(html, order) {
    const START = '<!-- ── SECTIONS START ── -->';
    const END = '\n</main>';
    const i = html.indexOf(START), j = html.indexOf(END);
    if (i < 0 || j < 0 || j < i) return html;         // markup moved; serve as-is

    const blocks = html.slice(i, j).split(/\n(?=<!-- ── )/);
    const byId = {};
    for (const b of blocks) {
        const m = b.match(/<section[^>]*\sid="([\w-]+)"/);
        if (m) byId[m[1]] = b.replace(/\s+$/, '');
    }
    // Anything the saved order doesn't mention still gets rendered, appended in
    // its original position — a stale order must never silently drop a section.
    const ids = order.filter(id => byId[id]);
    for (const id of Object.keys(byId)) if (!ids.includes(id)) ids.push(id);
    if (!ids.length) return html;

    return html.slice(0, i) + ids.map(id => byId[id]).join('\n\n') + '\n' + html.slice(j);
}

// ── Shared page parts ──
// Every page is read through readPage, which swaps <!--INCLUDE:name--> for
// partials/name.html, so the header and footer exist once.
const PARTIALS = path.join(__dirname, 'partials');
const partialFiles = () => (fs.existsSync(PARTIALS) ? fs.readdirSync(PARTIALS).map(f => path.join(PARTIALS, f)) : []);
// Styles and scripts get a ?v= that changes with every deploy, so a browser
// can never pair a new page with a stylesheet it saved earlier.
const ASSET_VER = (process.env.VERCEL_GIT_COMMIT_SHA || Date.now().toString(36)).slice(-8);
function readPage(file) {
    return fs.readFileSync(file, 'utf8').replace(/<!--INCLUDE:([\w-]+)-->/g,
        (m, name) => fs.readFileSync(path.join(PARTIALS, name + '.html'), 'utf8'))
        .replace(/((?:href|src)="\/?(?:assets|jeff)\/[\w.-]+\.(?:css|js))"/g, '$1?v=' + ASSET_VER + '"');
}

// ── /deals: today's Amazon deals ──
// The list is rebuilt hourly from Amazon's Creators API by the cron route below
// and saved as one document; it is rendered into deals.html here, so the page
// works and is indexable without scripts. Amazon is never called from a page.
const DEALS_PAGE = path.join(__dirname, 'deals.html');
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = s => String(s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Always with cents: "$8" beside "$12.99" read as two different formats.
const money = n => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Missing photo: a light brand-blue tile with a tag icon (style guide), never a broken image.
const NOPIC = '<svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true" focusable="false"><path fill="currentColor" d="M21.4 11.6 12.4 2.6A2 2 0 0 0 11 2H4a2 2 0 0 0-2 2v7c0 .53.21 1.04.59 1.41l9 9a2 2 0 0 0 2.82 0l7-7a2 2 0 0 0 0-2.82ZM6.5 8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z"/></svg>';
const icon = id => `<svg class="ico" aria-hidden="true" focusable="false"><use href="/assets/icons.svg#${id}"/></svg>`;
const NEW_TAB = '<span class="sr-only"> (opens in a new tab)</span>';

// No fresh list (no credentials yet, API down, or the copy is over 24 hours
// old): no prices and no product photos, just a way to Jeff's Amazon picks.
function renderNoDeals(opts) {
    const shop = (text, cls) => `<a${cls ? ` class="${cls}"` : ''} href="${amazonDeals.STOREFRONT}" target="_blank" rel="sponsored noopener">${text}${NEW_TAB}</a>`;
    if (opts && opts.topOnly) {
        return { total: '', cards: `            <li class="deal deal-fallback">${shop(`<span class="deal-name">Shop Jeff’s picks on Amazon</span><span class="deal-store">Amazon storefront</span>`)}</li>` };
    }
    const section = `        <section class="cat deals-fallback" id="shop-amazon" aria-labelledby="shop-amazon-h">
            <div class="cat-head"><h2 id="shop-amazon-h">Today’s deals are on the way</h2></div>
            <p>We’re refreshing today’s list. In the meantime, browse Jeff’s picks on Amazon.</p>
            <ul class="fallback-cats">
${amazonDeals.CATEGORIES.map(c => `                <li>${shop(escHtml(c.name))}</li>`).join('\n')}
            </ul>
        </section>`;
    return fillDealsPage({
        CAT_OPTIONS: '', DEALS: section, DEAL_COUNT: '',
        PRICES_AT: '', ASOF: '', VERIFIED: '', UPDATED_ISO: '', UPDATED: 'recently', BODY_CLASS: 'no-deals',
    });
}
function fillDealsPage(values) {
    return readPage(DEALS_PAGE).replace(/<!--([A-Z_]+)-->/g, (m, name) => (name in values ? values[name] : m));
}

// doc: the saved Amazon list, already checked fresh; null renders the fallback.
function renderDealsPage(doc, opts) {
    if (!doc) return renderNoDeals(opts);
    const asOf = amazonDeals.formatAsOf(doc.fetchedAt);
    // On /deals phone cards the day is hidden: the header pill and the disclosure carry the full stamp.
    const asOfCard = asOf.replace(/, (.*)$/, '<span class="asof-day">, $1</span>');
    // Links and photos are checked again here: only Amazon's own reach the page.
    const cats = doc.categories
        .map(c => ({ name: c.name, id: 'cat-' + slug(c.name), deals: (c.deals || []).filter(d => amazonDeals.AMAZON_URL.test(d.url)) }))
        .filter(c => c.deals.length);
    // One continuous grid, best first (owner, Dec 1): by the list's site-wide rank (1 = best),
    // across all categories. A saved list from before ranks existed falls back to the categories
    // taking turns (each one's best deal, then each one's second best...). data-num is the position
    // in that order; sorts and filters use it as the tie-break. Category is a filter, not a section.
    const all = [];
    const ranked = cats.every(c => c.deals.every(d => Number.isFinite(Number(d.rank)) && d.rank !== null && d.rank !== ''));
    if (ranked) {
        cats.forEach(c => c.deals.forEach(d => all.push({ d, id: c.id })));
        all.sort((a, b) => Number(a.d.rank) - Number(b.d.rank));
    } else {
        for (let r = 0; r < Math.max(0, ...cats.map(c => c.deals.length)); r++) {
            cats.forEach(c => { if (c.deals[r]) all.push({ d: c.deals[r], id: c.id }); });
        }
    }
    all.forEach((x, n) => { x.num = n + 1; });
    const total = all.length;
    const catOptions = cats.map(c => `<option value="${c.id}">${escHtml(c.name)} (${c.deals.length})</option>`).join('');
    const pic = (d, eager) => (d.image && amazonDeals.AMAZON_IMG.test(d.image.url)
        ? `<img src="${escHtml(d.image.url)}" alt="" width="${Number(d.image.width) || 500}" height="${Number(d.image.height) || 500}"${eager ? ' loading="eager" fetchpriority="high"' : ' loading="lazy"'} decoding="async" referrerpolicy="no-referrer">`
        : `<span class="nopic">${NOPIC}</span>`);
    const saved = d => Math.round(d.saved);
    // SAVE sticker (style guide): whole dollars, only when the saving is real money.
    const sticker = d => saved(d) >= 5 ? `<span class="save" aria-hidden="true"><span>Save<br><b>$${saved(d).toLocaleString('en-US')}</b></span></span>` : '';
    // One link per card. Read in order: name, price, was, saving, badges, store, new tab, then the
    // time the price was checked (Amazon requires it beside the price). The paid-link disclosure
    // sits under the grid and in the footer (owner, Dec 1); every link keeps rel="sponsored".
    const tags = d => (d.top ? `<span class="pick">${icon('star')}Top pick</span>` : '') + (d.badge ? `<span class="badge">${escHtml(d.badge)}</span>` : '');
    const card = (x, cls, eager) => { const d = x.d; return `            <li class="deal${cls || ''}" data-num="${x.num}" data-asin="${escHtml(d.asin)}" data-price="${Number(d.price)}" data-off="${Number(d.off)}" data-saved="${saved(d)}" data-store="Amazon"${d.top ? ' data-top="1"' : ''} data-cat="${x.id}"><a href="${escHtml(d.url)}" target="_blank" rel="sponsored noopener">
                <span class="deal-pic">${pic(d, eager)}${sticker(d)}</span>
                <span class="deal-name">${escHtml(d.name)}</span>
                <span class="deal-price"><span class="now">${money(d.price)}</span><span class="off">-${Number(d.off)}%</span><span class="was"><span class="sr-only">${escHtml(d.wasLabel || 'was')} </span>${money(d.was)}</span></span><span class="sr-only">, you save ${money(d.saved)}</span>
                <span class="deal-tags">${tags(d)}</span>
                <span class="deal-store">Buy at Amazon${NEW_TAB}</span>
                <span class="deal-meta"><span class="asof">as of ${asOfCard}</span></span>
            </a></li>`; };
    const grid = `        <h2 class="sr-only" id="grid-h">Deals</h2>
        <ul class="list" id="grid" aria-labelledby="grid-h">
${all.map((x, n) => card(x, '', n < 2)).join('\n')}
        </ul>`;
    // The home page rack (phones show six, wider screens five): impulse buys first (owner, Dec 1).
    // Cheap and deeply discounted, best-ranked first, at most two from one category so it is not
    // all board games; any places left go to the best deals overall.
    const perCat = {};
    const impulse = all.filter(x => Number(x.d.price) <= 50 && Number(x.d.off) >= 35 && (perCat[x.id] = (perCat[x.id] || 0) + 1) <= 2);
    const top = impulse.concat(all.filter(x => !impulse.includes(x))).slice(0, 6);
    if (opts && opts.topOnly) return { cards: top.map((x, n) => card(x, ' feat', n < 2)).join('\n'), total: String(total) };
    return fillDealsPage({
        CAT_OPTIONS: catOptions, DEALS: grid,
        DEAL_COUNT: String(total),
        PRICES_AT: `Prices and availability are accurate as of ${asOf} and are subject to change. Any price and availability information displayed on Amazon.com at the time of purchase will apply to the purchase of this product. `,
        ASOF: asOf,
        VERIFIED: `<p class="verified">${icon('check')}Prices checked ${asOf}</p>`,
        UPDATED_ISO: escHtml(doc.fetchedAt),
        UPDATED: amazonDeals.formatDay(doc.fetchedAt),
        BODY_CLASS: '',
    });
}
// The saved list, or null when there is none under 24 hours old.
async function freshDeals() {
    const doc = await storage.read(DOC.amazonDeals, null);
    return amazonDeals.isFresh(doc) ? doc : null;
}
// Built pages are kept until a source file or the deals list changes. Links
// shared on social carry a unique ?fbclid, which misses the CDN, so on launch
// day most page views reach this code; rebuilding 75 cards each time capped it
// at a few hundred pages a second.
const built = new Map();    // key -> { stamp, html }
function memo(key, files, build, version) {
    const stamp = files.concat(partialFiles()).map(f => fs.statSync(f).mtimeMs).join() + '|' + (version || '');
    const hit = built.get(key);
    if (hit && hit.stamp === stamp) return hit.html;
    const html = build();
    built.set(key, { stamp, html });
    return html;
}
app.get(['/deals', '/deals/'], wrap(async (req, res) => {
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', PAGE_CACHE);
    const doc = await freshDeals();
    let html;
    try {
        html = memo('deals', [DEALS_PAGE], () => renderDealsPage(doc), doc ? doc.fetchedAt : 'none');
    } catch (e) {
        // A malformed list must not take the page down: show the no-prices version.
        console.error('deals page:', e.message);
        html = renderDealsPage(null);
    }
    res.send(html);
}));
app.get('/deals.html', (req, res) => res.redirect(301, '/deals'));
// Privacy and affiliate disclosures, linked from every footer.
app.get(['/privacy', '/privacy/'], (req, res) => {
    const file = path.join(__dirname, 'privacy.html');
    res.set('Cache-Control', PAGE_CACHE).type('html').send(memo('privacy', [file], () => readPage(file)));
});
app.get('/privacy.html', (req, res) => res.redirect(301, '/privacy'));

app.get(['/', '/index.html'], async (req, res, next) => {
    try {
        const content = await getContent();
        const order = Array.isArray(content.sectionOrder) && content.sectionOrder.length
            ? content.sectionOrder
            : DEFAULT_CONTENT.sectionOrder;
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.set('Cache-Control', PAGE_CACHE);
        const doc = await freshDeals();
        res.send(memo('home:' + order.join(','), [INDEX_PATH], () => {
            let html = reorderSections(readPage(INDEX_PATH), order);
            let t;
            try { t = renderDealsPage(doc, { topOnly: true }); }
            catch (e) { console.error('home deals:', e.message); t = renderDealsPage(null, { topOnly: true }); }
            return html.replace('<!--HOME_DEALS-->', t.cards)
                .replace('<!--BODY_CLASS-->', doc ? '' : 'no-deals');
        }, doc ? doc.fetchedAt : 'none'));
    } catch (e) {
        // Still expand the shared header and footer; the raw file has neither.
        res.send(readPage(INDEX_PATH).replace('<!--BODY_CLASS-->', 'no-deals'));
    }
});

const serveStatic = express.static(__dirname, {
    index: 'index.html', dotfiles: 'deny',
    setHeaders: (res, file) => res.setHeader('Cache-Control', /\.html$/.test(file)
        ? PAGE_CACHE
        : STATIC_CACHE),
});
// Only allowlisted paths reach the file server; everything else carries on to
// the API routes below and, failing those, the 404 page.
app.use((req, res, next) => (req.path === '/' || isPublicFile(req.path) ? serveStatic(req, res, next) : next()));

// ── YOUTUBE CACHE ──
const youtubeFeed = require('./lib/youtubeFeed');
const YT_CHANNEL_ID = 'UC7PYy5Tx1WhbnGKc3KJeRKw';
const YT_CACHE_TTL  = 60 * 60 * 1000; // 1 hour
let ytCache = { data: null, fetchedAt: 0 };

// Long-form videos plus live and premiere replays; never Shorts (lib/youtubeFeed.js).
async function fetchYouTubeVideos() {
    const lists = await Promise.all(youtubeFeed.feedUrls(YT_CHANNEL_ID).map(async (url, i) => {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
            if (!res.ok) throw new Error(`YouTube RSS ${res.status}`);
            return youtubeFeed.parseFeed(await res.text());
        } catch (err) {
            if (i === 0) throw err;  // the videos feed is required; the live one is a bonus
            return [];
        }
    }));
    const videos = youtubeFeed.mergeFeeds(lists);
    if (!videos.length) throw new Error('no videos in feed');
    return videos.slice(0, 8);
}

// Look up a title for a video that isn't in the recent-uploads feed. oEmbed is
// public and unkeyed, so pinning an older video costs nothing.
async function fetchVideoTitle(id) {
    try {
        const r = await fetch('https://www.youtube.com/oembed?format=json&url=' +
            encodeURIComponent('https://www.youtube.com/watch?v=' + id), { signal: AbortSignal.timeout(5000) });
        if (!r.ok) return null;
        const j = await r.json();
        return j.title || null;
    } catch (_) { return null; }
}

// ── API: YouTube feed ──
app.get('/api/youtube', wrap(async (req, res) => {
    const now = Date.now();
    let payload;
    if (ytCache.data && now - ytCache.fetchedAt < YT_CACHE_TTL) {
        payload = ytCache.data;
    } else {
        try {
            const videos = await fetchYouTubeVideos();
            ytCache = { data: { videos }, fetchedAt: now };
            payload = ytCache.data;
        } catch (err) {
            payload = ytCache.data || { videos: [{ id: 'pVH0evvebRw', title: 'Latest Episode', published: '' }] };
        }
    }

    // A pinned episode is promoted to the front rather than replacing the list,
    // so the archive strip still shows everything.
    let videos = payload.videos;
    try {
        const { featuredVideo } = await getContent();
        if (featuredVideo && featuredVideo.mode === 'manual' && featuredVideo.videoId) {
            const id = featuredVideo.videoId;
            const existing = videos.find(v => v.id === id);
            if (existing) videos = [existing].concat(videos.filter(v => v.id !== id));
            else {
                const title = await fetchVideoTitle(id);
                if (title) videos = [{ id, title, published: '' }].concat(videos);
            }
        }
    } catch (_) { /* pinning is a nicety; never break the feed over it */ }

    // Sent alongside rather than baked into the video object: it belongs to the
    // hero slot, not to the video, and the archive strip must keep using its own
    // per-video thumbnails.
    let featuredPoster = '';
    try {
        const { featuredVideo } = await getContent();
        const u = featuredVideo && featuredVideo.posterUrl;
        // http(s) only. This string lands in an img src on the public page.
        if (u && /^https?:\/\//i.test(u)) featuredPoster = u;
    } catch (_) { /* falls back to the YouTube thumbnail */ }

    res.json({ videos, featuredPoster });
}));

// ── API: Live channel stats ──
// The hero's subscriber figure was a number typed in by hand. This reads the
// real one. Note YouTube itself only publishes the count to three significant
// figures, so it already arrives rounded — asking for finer precision than
// that isn't possible through the public API.
const STATS_TTL = 5 * 60 * 1000;
let statsCache = { data: null, at: 0 };

app.get('/api/stats', wrap(async (req, res) => {
    const key = process.env.YT_API_KEY;
    if (!key) return res.json({ subscribers: null });

    if (statsCache.data && Date.now() - statsCache.at < STATS_TTL) {
        return res.json(statsCache.data);
    }
    try {
        const r = await fetch('https://www.googleapis.com/youtube/v3/channels?part=statistics&id=' +
            YT_CHANNEL_ID + '&key=' + key, { signal: AbortSignal.timeout(5000) });
        const j = await r.json();
        const stats = j && j.items && j.items[0] && j.items[0].statistics;
        if (!stats) throw new Error('no statistics in response');

        const subs = Number(stats.subscriberCount);
        const data = {
            subscribers: subs,
            // Rounded to the nearest thousand for display.
            subscribersRounded: Math.round(subs / 1000) * 1000,
            videos: Number(stats.videoCount) || null,
            views: Number(stats.viewCount) || null,
            fetchedAt: new Date().toISOString(),
        };
        statsCache = { data, at: Date.now() };
        res.json(data);
    } catch (_) {
        // Stale beats blank; blank beats a wrong number.
        res.json(statsCache.data || { subscribers: null });
    }
}));

// ── API: Live scam alerts (federal consumer-protection agencies only) ──
// Read-only and cached in memory by the module, so this works fine on the
// ephemeral filesystem that blocks the write-backed endpoints below.
app.get('/api/scams', async (req, res) => {
    try {
        res.json(await getScamFeed());
    } catch (err) {
        // An empty list renders as "check back soon" rather than a broken section.
        res.json({ alerts: [], updatedAt: null, sources: [] });
    }
});

// ── SITE CONTENT: public read (edits saved earlier still apply) ──
// A document saved before a field existed simply won't have it, so stored
// content is layered over the defaults rather than replacing them. Without
// this, every field added from here on would read as undefined for anyone who
// had already used the control board once.
function withDefaults(stored) {
    const merged = Object.assign({}, DEFAULT_CONTENT, stored || {});
    // An order saved before a redesign can name sections that no longer exist,
    // which would then fail validation on every admin save. Keep the known ids,
    // and append any new sections the saved order doesn't mention.
    const known = DEFAULT_CONTENT.sectionOrder;
    const saved = Array.isArray(merged.sectionOrder) ? merged.sectionOrder.filter(id => known.includes(id)) : [];
    merged.sectionOrder = saved.concat(known.filter(id => !saved.includes(id)));
    return merged;
}

async function getContent() {
    return withDefaults(await readDB(DOC.content, null));
}

app.get('/api/content', wrap(async (req, res) => {
    res.json(await getContent());
}));

// ── DEALS OF THE WEEK (shop links): public read ──
app.get('/api/deals', wrap(async (req, res) => {
    res.json({ deals: await readDB(DOC.deals, DEFAULT_DEALS) });
}));

// ── CRON: rebuild today's Amazon deals (hourly, see vercel.json) ──
// Vercel sends CRON_SECRET as a bearer token; anyone else is turned away, so
// the API quota can't be burned from outside. On failure the saved list is
// left alone: it stays on the page until it is 24 hours old.
function isCron(req) {
    const secret = process.env.CRON_SECRET;
    if (!secret) return false;
    const got = Buffer.from(req.get('authorization') || ''), want = Buffer.from('Bearer ' + secret);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
}
app.get('/api/cron/amazon-deals', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isCron(req)) return res.status(401).json({ error: 'unauthorized' });
    try {
        const doc = await amazonDeals.refresh();
        await storage.write(DOC.amazonDeals, doc);
        res.json({ ok: true, fetchedAt: doc.fetchedAt, deals: doc.categories.reduce((n, c) => n + c.deals.length, 0) });
    } catch (e) {
        console.error('amazon deals refresh:', e.message);
        res.status(e.code === 'not_configured' ? 503 : 502).json({ error: e.message });
    }
}));

// Temporary: two pages for testing which tags make Messages animate a link preview. Remove once settled.
const previewTest = tags => (req, res) => res.set('Cache-Control', 'no-store').type('html').send(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Rossen Reports preview test</title>` +
    `<meta property="og:title" content="Rossen Reports preview test"><meta property="og:type" content="video.other">${tags}</head><body><a href="/">Rossen Reports</a></body></html>`);
const OGV = `<meta property="og:video" content="${SITE}/og-preview.mp4"><meta property="og:video:url" content="${SITE}/og-preview.mp4"><meta property="og:video:secure_url" content="${SITE}/og-preview.mp4"><meta property="og:video:type" content="video/mp4"><meta property="og:video:width" content="1200"><meta property="og:video:height" content="630">`;
app.get('/preview-test-a', previewTest(OGV));      // video only, no image
app.get('/preview-test-b', previewTest(OGV + `<meta property="og:image" content="${SITE}/og-preview.jpg"><meta name="twitter:card" content="player"><meta name="twitter:player:stream" content="${SITE}/og-preview.mp4"><meta name="twitter:player:stream:content_type" content="video/mp4"><meta name="twitter:player:width" content="1200"><meta name="twitter:player:height" content="630">`));

// Anything no route or file matched.
app.use(notFound);

// On Vercel this module is imported by api/index.js and the platform owns the
// listener; only bind a port when run directly (local dev).
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Rossen Reports running at http://localhost:${PORT}`);
    });
}

module.exports = app;
module.exports.renderDealsPage = renderDealsPage;     // for the tests
