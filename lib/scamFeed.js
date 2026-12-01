// Live scam-alert feed, sourced exclusively from federal consumer-protection agencies.
//
// Why government-only: this feed publishes automatically under Jeff's byline. His
// credibility is the product, so nothing reaches the page unless a federal agency
// already vetted and published it. That constraint is enforced twice here — by the
// SOURCES list, and again by isGovUrl() on every individual item — so a redirect or
// a mangled feed entry can't sneak a non-.gov link onto the site.

// One gate shared by every attorney-general feed. They publish everything the
// office does — antitrust, environmental, criminal — so the headline has to be
// about consumers being ripped off, and the deny list drops subjects that would
// be jarring on a consumer page even when they mention fraud.
const AG_REQUIRES = /\b(scams?|fraud|fraudulent|defraud\w*|deceptive|robocalls?|telemarketing|identity theft|ponzi|pyramid scheme|price goug\w*|imposters?|impersonat\w*|phishing|consumer alert|consumer warning|warns? consumers?|sweepstakes|lottery|debt relief|predatory)\b/i;
const AG_EXCLUDES = /\b(immigration|immigrant|alien|visa|deport\w*|voting|election|ballot|firearms?|narcotics?|drug traffick\w*|fentanyl|opioid|child|minor|sexual|abortion|terror\w*|human traffick\w*|assault|murder|homicide|kidnap\w*|merger|antitrust|emissions|pollution|medicaid|embezzl\w*|tax (fraud|evasion|return preparers?)|gang)\b/i;

function stateAGs(list) {
    return list.map(s => ({
        id: s.agency.toLowerCase().replace(/\W+/g, '-'),
        agency: s.agency,
        label: s.label,
        url: s.url,
        trusted: false,
        requires: AG_REQUIRES,
        excludes: AG_EXCLUDES,
        // Their descriptions are press boilerplate ("FOR IMMEDIATE RELEASE ...
        // Contact: ..."), not a summary, so none is shown.
        noSummary: true,
        tier: 3,
    }));
}

const SOURCES = [
    {
        id: 'ftc-alerts',
        agency: 'FTC',
        label: 'Federal Trade Commission',
        url: 'https://consumer.ftc.gov/blog/rss',
        // The FTC's consumer-alerts blog exists to warn people about scams; its
        // entire output is on-topic, so it skips the keyword gate below.
        trusted: true,
        tier: 1,
    },
    {
        id: 'ftc-press',
        agency: 'FTC',
        label: 'Federal Trade Commission',
        url: 'https://www.ftc.gov/feeds/press-release.xml',
        trusted: false,
    },
    {
        id: 'cfpb',
        agency: 'CFPB',
        label: 'Consumer Financial Protection Bureau',
        url: 'https://www.consumerfinance.gov/about-us/newsroom/feed/',
        trusted: false,
        tier: 1,
    },
    {
        // Prosecutions rather than warnings — a useful second angle when DOJ
        // announces a robocall shutdown or an elder-fraud sweep.
        //
        // But this feed is every federal press release, and the shared SCAM_TERMS
        // gate is far too loose for it: on a sample of 25 it let through an
        // immigration case and a voting case, because their summaries happened to
        // say "fraudulently". Those must never appear on a consumer scam page. So
        // this source carries its own narrower rules — the headline has to be
        // about defrauding ordinary people, and anything in the deny list is
        // dropped outright even if it matches.
        //
        // Expect it to contribute nothing most weeks. That is the intended
        // behaviour: silence is the correct output when there is no consumer
        // scam story, and a false positive here costs more than a missed one.
        id: 'doj',
        agency: 'DOJ',
        label: 'U.S. Department of Justice',
        url: 'https://www.justice.gov/news/rss?type=press_release',
        trusted: false,
        requires: /\b(scams?|romance scam|elder fraud|tech support fraud|robocalls?|telemarketing|identity theft|ponzi|pyramid scheme|consumer fraud|deceptive marketing|lottery fraud|sweepstakes|imposters?|impersonat\w*|grandparent scam|investment fraud|charity fraud)\b/i,
        excludes: /\b(immigration|immigrant|alien|visa|deport\w*|naturaliz\w*|voting|election|ballot|firearms?|narcotics?|drug traffick\w*|methamphetamine|fentanyl|cocaine|child|minor|sexual|terror\w*|espionage|classified|human traffick\w*|assault|murder|homicide|kidnap\w*)\b/i,
    },
    {
        // Product recalls. Every item in this feed is a recall notice, so it skips
        // the keyword gate and carries its own chip. It publishes in batches a few
        // days apart, so newest-first would bury it under the daily agencies;
        // `reserve` keeps a few recall slots in the feed whatever the dates.
        id: 'cpsc-recalls',
        agency: 'CPSC',
        label: 'U.S. Consumer Product Safety Commission',
        url: 'https://www.cpsc.gov/Newsroom/CPSC-RSS-Feed/Recalls-RSS',
        trusted: true,
        category: 'Recall',
        reserve: 3,
        tier: 1,
        // "... Due to Fall Hazard; Violate Mandatory Standard for ..." keeps the
        // headline readable by stopping at the semicolon. Nothing is reworded.
        trimTitle: /;\s.*$/,
    },
    ...stateAGs([
        // State attorneys general are the other half of consumer protection, and
        // they warn about things the FTC never gets to — storm-chaser contractors
        // after a hurricane, a gift-card scam working one metro area. Like DOJ,
        // their feeds are all press releases, so the same strict gating applies.
        { agency: 'NC DOJ', label: 'North Carolina Department of Justice', url: 'https://ncdoj.gov/feed/' },
        { agency: 'AZ AG',  label: 'Arizona Attorney General',            url: 'https://www.azag.gov/rss.xml' },
        { agency: 'PA AG',  label: 'Pennsylvania Attorney General',       url: 'https://www.attorneygeneral.gov/feed/' },
        { agency: 'CO AG',  label: 'Colorado Attorney General',           url: 'https://coag.gov/press-releases/feed/' },
    ]),
];

// Applied to broad newsroom feeds, which mix scam enforcement in with mergers,
// rulemaking, and data releases. The headline has to carry one of these: a
// release that only mentions fraud deep in its summary is usually about
// something else (an antitrust order, a rule, a data release), so it is kept
// only as a backup for a quiet week. Whole words only.
const SCAM_TERMS = /\b(scams?|scammers?|anti-scam|fraud\w*|defraud\w*|deceptive|deceiv\w*|deception|phishing|imposters?|impostors?|impersonat\w*|robocalls?|telemarket\w*|identity theft|bogus|sham|ponzi|pyramid scheme|con artists?|hidden fees|junk fees|overcharg\w*|more than advertised|phantom debt|price goug\w*|consumer alert)\b/i;

// The label on each alert. Matched against the headline first; the first rule
// that matches wins, so the most specific are listed first. Every term is
// whole-word. If the headline matches nothing, the summary is tried, but only
// counts when exactly one rule matches it, so a summary that wanders across
// topics gets the plain fallback instead of a guess. A wrong label is worse
// than a plain one.
const CATEGORIES = [
    ['Charity scams',  /\b(charit(y|ies|able)|donat(e|es|ed|ing|ions?)|giving tuesday|fundrais\w*)\b/i],
    ['Impostor scams', /\b(imposters?|impostors?|impersonat\w*|posing as|pretending to be|fake (ftc|irs|government|agents?)|grandkids?|grandparents?|grandpa|grandma|jury duty|va benefits|irs|social security|medicare)\b/i],
    ['Phone and text scams', /\b(robocalls?|phone (calls?|scams?)|text messages?|texts|smishing|spam calls?|telemarket\w*|voicemails?)\b/i],
    ['Social media scams', /\b(social media|facebook|instagram|tiktok)\b/i],
    ['Online shopping', /\b(shopping|shoppers?|black friday|cyber monday|small business saturday|buying|buy from|online (stores?|sellers?|orders?|purchases?)|packages?|deliver(y|ies))\b/i],
    ['Job scams',      /\b(job scams?|jobs?|work from home|employment|hiring)\b/i],
    ['Hidden fees',    /\b(hidden fees|junk fees|more than advertised|overcharg\w*|price transparency)\b/i],
    ['Money and banking', /\b(gift cards?|wire transfers?|crypto\w*|bitcoin|banks?|banking|payment apps?|zelle|venmo|cash app|loans?|debts?|credit|investments?|ponzi)\b/i],
];
const FALLBACK_SCAM = 'Scam alert';
const FALLBACK_NEWS = 'Consumer news';
const SCAM_WORDS = /\b(scams?|scammers?|fraud\w*|defraud\w*)\b/i;

const CACHE_TTL = 30 * 60 * 1000; // 30 min
const MAX_ITEMS = 12;
const SUMMARY_MAX = 140;
const MAX_AGE_DAYS = 45;        // older items only come back to fill a quiet week
const FETCH_TIMEOUT = 8000;

let cache = { data: null, fetchedAt: 0 };

// ── parsing helpers ──

function decodeEntities(s) {
    if (!s) return '';
    // Run twice: these feeds double-encode (the raw XML carries "&amp;nbsp;", which
    // is an XML-escaped HTML entity and needs both layers stripped).
    let out = String(s);
    for (let pass = 0; pass < 2; pass++) {
        out = out
            .replace(/&nbsp;/g, ' ')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
            .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
    }
    return out;
}

function stripTags(s) { return String(s || '').replace(/<[^>]*>/g, ' '); }
function clean(s) { return decodeEntities(stripTags(decodeEntities(s))).replace(/\s+/g, ' ').trim(); }

function tag(item, name) {
    const m = item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
    return m ? m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '').trim() : '';
}

// The FTC consumer-alerts feed is malformed: <title> contains a full anchor tag and
// <link> holds a double-URL-encoded fragment that doesn't resolve. The only reliable
// canonical URL in the entry is the href inside that title anchor, so prefer it.
function extractLink(item) {
    const rawTitle = tag(item, 'title');
    const href = rawTitle.match(/href=["']([^"']+)["']/i);
    if (href) return decodeEntities(href[1]);

    const link = decodeEntities(tag(item, 'link'));
    if (link && !link.includes('%3C')) return link; // %3C = an encoded "<", i.e. mangled

    const guid = decodeEntities(tag(item, 'guid'));
    return guid.startsWith('http') ? guid : '';
}

function isGovUrl(url) {
    try {
        const u = new URL(url);
        // Any hostname under .gov, rather than a hand-maintained list of agencies.
        // The registry restricts .gov to US government bodies, so this is the same
        // guarantee with none of the maintenance — the previous list silently
        // dropped every DOJ item because justice.gov had not been added to it,
        // and that failure is invisible: the feed just looks empty.
        return u.protocol === 'https:' && /(^|\.)gov$/.test(u.hostname);
    } catch (_) { return false; }
}

function categorize(title, summary = '') {
    for (const [name, re] of CATEGORIES) if (re.test(title)) return name;
    const hits = CATEGORIES.filter(([, re]) => re.test(summary));
    if (hits.length === 1) return hits[0][0];
    return SCAM_WORDS.test(`${title} ${summary}`) ? FALLBACK_SCAM : FALLBACK_NEWS;
}

// One plain line from the feed's own description: the dateline is dropped
// ("BOSTON – ..."), whole sentences are kept while they fit, otherwise it is cut
// at a word. Never reworded, and empty when the feed has nothing.
function summarize(text) {
    let s = String(text || '').replace(/^[A-Z][A-Za-z.,' ]{1,40}\s[–—-]\s+/, '').trim();
    if (s.length <= SUMMARY_MAX) return s;
    let out = '';
    for (const sentence of s.match(/[^.!?]+[.!?]+(\s|$)/g) || []) {
        if ((out + sentence).trim().length > SUMMARY_MAX) break;
        out += sentence;
    }
    if (out.trim()) return out.trim();
    s = s.slice(0, SUMMARY_MAX);
    return s.slice(0, s.lastIndexOf(' ')).replace(/[\s,;:–—-]+$/, '') + '…';
}

function parseItems(xml, src) {
    const out = [];
    for (const [item] of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
        let title = clean(tag(item, 'title'));
        if (src.trimTitle) title = title.replace(src.trimTitle, '').trim();
        const link = extractLink(item);
        const summary = clean(tag(item, 'description'));
        const published = tag(item, 'pubDate');
        const ts = Date.parse(published);

        if (!title || !isGovUrl(link) || !Number.isFinite(ts)) continue;

        // A source may carry its own rules where the shared gate is too blunt.
        // excludes wins over requires: a deny-listed subject is dropped even if
        // it also matches, because those are the items that most need keeping out.
        if (src.excludes && src.excludes.test(`${title} ${summary}`)) continue;
        // strong: the headline itself is about a scam or consumer warning.
        // weak: only the summary is; kept as a backup for a quiet week.
        const gate = src.requires || SCAM_TERMS;
        const strong = src.trusted || gate.test(title);
        if (!strong && !gate.test(summary)) continue;

        out.push({
            title,
            url: link,
            summary: src.noSummary ? '' : summarize(summary),
            agency: src.agency,
            agencyLabel: src.label,
            category: src.category || categorize(title, src.noSummary ? '' : summary),
            published: new Date(ts).toISOString(),
            tier: src.tier || 2,
            strong,
        });
    }
    return out;
}

async function fetchSource(src) {
    const res = await fetch(src.url, {
        headers: { 'User-Agent': 'RossenReports/1.0 (+https://www.rossenreports.com)' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    if (!res.ok) throw new Error(`${src.id} ${res.status}`);
    return parseItems(await res.text(), src);
}

const DAY = 86400000;
const STOP = new Set('a an and the of for to on in at by with from your you how this that are is be not about over its after as or what'.split(' '));
function words(title) {
    return new Set(title.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(w => w.length > 2 && !STOP.has(w)));
}
function similar(a, b) {
    const A = words(a), B = words(b);
    let both = 0;
    for (const w of A) if (B.has(w)) both++;
    return both / (A.size + B.size - both || 1) >= 0.6;
}
// "Portable Bed Rails" and "Easymake Bed Rails" are different recalls of the
// same kind of product; the product's last two words tell them apart from the rest.
function recallKey(title) {
    const m = title.match(/\brecalls?\s+(.*?)(\s+due to\b|$)/i);
    return (m ? m[1] : title).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).slice(-2).join(' ');
}

// Picks and orders the alerts. Pure, so the tests can feed it fixed items.
function pickAlerts(all, now = Date.now()) {
    // DOJ syndicates one release across every district that touched it, each
    // with its own URL, so a URL check alone lets duplicates through.
    const seenUrl = new Set(), seenTitle = new Set(), items = [];
    for (const it of all) {
        const urlKey = it.url.toLowerCase();
        const titleKey = it.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        if (seenUrl.has(urlKey) || seenTitle.has(titleKey)) continue;
        seenUrl.add(urlKey); seenTitle.add(titleKey);
        items.push(it);
    }

    // Newest first, but consumer-facing sources (FTC consumer advice, CFPB,
    // CPSC) outrank press releases, and state AGs rank lowest: a state release
    // has to be days newer to beat an FTC post. Old or summary-only matches
    // are only there to fill a quiet week.
    const score = it => Date.parse(it.published) - ((it.tier || 2) - 1) * 2 * DAY -
        (it.strong === false ? 7 * DAY : 0) -
        (now - Date.parse(it.published) > MAX_AGE_DAYS * DAY ? 60 * DAY : 0);
    const ranked = items.slice().sort((a, b) => score(b) - score(a));

    const picked = [];
    // One topic shouldn't fill the list: a second item with the same label
    // within two days of one already picked, or with a near-identical
    // headline, is dropped. (Three Giving Tuesday charity warnings on one day
    // become one.) Recalls are each a different product, so they are kept.
    const isDup = it => it.category !== 'Recall' && picked.some(p =>
        p.category !== 'Recall' &&
        Math.abs(Date.parse(p.published) - Date.parse(it.published)) < 2 * DAY &&
        ((p.category === it.category && p.category !== FALLBACK_SCAM && p.category !== FALLBACK_NEWS) || similar(p.title, it.title)));

    // Recalls publish in batches a few days apart, so they get reserved slots,
    // different kinds of product first.
    for (const src of SOURCES.filter(s => s.reserve)) {
        const mine = ranked.filter(x => x.agency === src.agency);
        const keys = new Set(), first = [];
        for (const it of mine) if (!keys.has(recallKey(it.title))) { keys.add(recallKey(it.title)); first.push(it); }
        picked.push(...first.concat(mine.filter(x => !first.includes(x))).slice(0, src.reserve));
    }
    // Cap any single agency's share so the feed reads as multi-source (CPSC posts
    // dozens of recalls at once, so it gets one past its reserve), then backfill
    // (still without repeats) so a quiet week fills the section.
    const capFor = a => {
        const src = SOURCES.find(s => s.agency === a && s.reserve);
        return src ? src.reserve + 1 : Math.ceil(MAX_ITEMS * 0.6);
    };
    const count = a => picked.filter(p => p.agency === a).length;
    for (const capped of [true, false]) {
        for (const it of ranked) {
            if (picked.length >= MAX_ITEMS) break;
            if (picked.includes(it) || isDup(it)) continue;
            if (capped && count(it.agency) >= capFor(it.agency)) continue;
            picked.push(it);
        }
    }
    // Best first, then a recall after every two other alerts, so a batch of
    // same-day recalls can't take over the rows people see first.
    picked.sort((a, b) => score(b) - score(a));
    const recalls = picked.filter(p => p.category === 'Recall');
    const others = picked.filter(p => p.category !== 'Recall');
    const out = picked[0] && picked[0].category === 'Recall' ? [recalls.shift()] : [];
    while (recalls.length || others.length) {
        out.push(...others.splice(0, 2));
        if (recalls.length) out.push(recalls.shift());
    }
    return out.map(({ tier, strong, ...it }) => it);
}

async function buildFeed() {
    const settled = await Promise.allSettled(SOURCES.map(fetchSource));
    const items = settled.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
    if (!items.length) throw new Error('no items from any source');

    return {
        alerts: pickAlerts(items),
        updatedAt: new Date().toISOString(),
        // deduped: two of the sources are separate FTC feeds and shouldn't be
        // credited twice in the "Sources:" line.
        sources: [...new Set(SOURCES.filter((_, i) => settled[i].status === 'fulfilled').map(s => s.label))],
    };
}

// Cached in memory only. The deployment target has a read-only filesystem, so there
// is nothing to write to — and a warm serverless container keeps this across requests
// anyway. A cold start just refetches, which costs one round trip.
async function getScamFeed() {
    const now = Date.now();
    if (cache.data && now - cache.fetchedAt < CACHE_TTL) return cache.data;
    try {
        const data = await buildFeed();
        cache = { data, fetchedAt: now };
        return data;
    } catch (err) {
        if (cache.data) return cache.data; // stale beats empty
        throw err;
    }
}

module.exports = { getScamFeed, categorize, summarize, parseItems, pickAlerts, SOURCES };
