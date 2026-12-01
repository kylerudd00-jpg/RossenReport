const test = require('node:test');
const assert = require('node:assert/strict');
const { categorize, summarize, parseItems, pickAlerts, SOURCES } = require('../lib/scamFeed');

const src = id => SOURCES.find(s => s.id === id);

test('labels real headlines by what they are about', () => {
    const cases = [
        ['Attorney General Jeff Jackson Warns North Carolinians to Watch for Charity Scams on Giving Tuesday', 'Charity scams'],
        ['Attorney General Mayes Warns Arizonans About Holiday Shopping and Charity Scams', 'Charity scams'],
        ['How to avoid charity scams when donating this Giving Tuesday', 'Charity scams'],
        ['“Grandpa, I need your help!” How to spot and avoid grandkid scams', 'Impostor scams'],
        ['How to spot fake FTC websites and FTC impersonators', 'Impostor scams'],
        ['A Veterans Day reminder on how to spot scams on social media', 'Social media scams'],
        ['Consumer Alert: Watch Out for Scams on Black Friday and Cyber Monday', 'Online shopping'],
        ['Buying something online? Here are some ways to protect yourself', 'Online shopping'],
        ['Attorney General Jeff Jackson Calls for Improvements to Federal Robocall Database to Combat Illegal Calls', 'Phone and text scams'],
        ['FTC says Progress Residential charged renters hidden fees', 'Hidden fees'],
        ['FTC Action Results in Court Issuing Temporary Restraining Order Halting Phantom Debt Collection Operation', 'Money and banking'],
    ];
    for (const [title, want] of cases) assert.equal(categorize(title), want, title);
});

test('falls back to a plain label when nothing matches with confidence', () => {
    assert.equal(categorize('Share your scam story: Global fraud networks and you',
        'That call about missing jury duty, a sweepstakes you won, or a crypto investment opportunity'), 'Scam alert');
    assert.equal(categorize('SHEIN to Pay $100 Million Over Allegations of Deceptive and Unfair Practices'), 'Consumer news');
    // whole words only: "texts" must not match inside "contexts"
    assert.equal(categorize('Scams in new contexts'), 'Scam alert');
});

test('summary is one plain line from the feed, never longer than about 140 characters', () => {
    assert.equal(summarize('BOSTON – A Miami developer has been charged.'), 'A Miami developer has been charged.');
    const long = 'Tomorrow is Giving Tuesday, a great opportunity to donate money to causes you care about. While plenty of legitimate charities are counting on your support, scammers are too.';
    assert.equal(summarize(long), 'Tomorrow is Giving Tuesday, a great opportunity to donate money to causes you care about.');
    const run = 'word '.repeat(60);
    const cut = summarize(run);
    assert.ok(cut.length <= 141 && cut.endsWith('…'));
    assert.equal(summarize(''), '');
});

function rss(items) {
    return '<rss><channel>' + items.map(([title, link, date, desc = '']) =>
        `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><description>${desc}</description></item>`).join('') + '</channel></rss>';
}

test('newsroom feeds need the scam in the headline; off-topic releases are dropped', () => {
    const xml = rss([
        ['FTC Finalizes Order Resolving Antitrust Concerns Stemming from Beretta, Ruger Stock Purchase Deal', 'https://www.ftc.gov/a', 'Wed, 25 Nov 2026 12:00:00 GMT', 'deceptive'],
        ['SHEIN to Pay $100 Million Over Allegations of Deceptive and Unfair Practices', 'https://www.ftc.gov/b', 'Tue, 24 Nov 2026 12:00:00 GMT'],
        ['FTC Sues to Block Acquisition', 'https://example.com/c', 'Tue, 24 Nov 2026 12:00:00 GMT', 'scam'],
    ]);
    const items = parseItems(xml, src('ftc-press'));
    assert.deepEqual(items.map(i => [i.title, i.strong]), [
        ['FTC Finalizes Order Resolving Antitrust Concerns Stemming from Beretta, Ruger Stock Purchase Deal', false],
        ['SHEIN to Pay $100 Million Over Allegations of Deceptive and Unfair Practices', true],
    ]);
});

test('state press boilerplate is not shown as a summary; recall titles stop at the semicolon', () => {
    const ag = parseItems(rss([['Attorney General Mayes Warns Arizonans About Holiday Shopping and Charity Scams', 'https://www.azag.gov/x',
        'Mon, 30 Nov 2026 10:00:00 GMT', 'FOR IMMEDIATE RELEASE Contact: press tax-deductible gifts']]), src('az-ag'));
    assert.equal(ag.length, 1);
    assert.equal(ag[0].summary, '');
    assert.equal(ag[0].category, 'Charity scams');
    const r = parseItems(rss([['HOMEAL US Recalls Portable Bed Rails Due to Risk of Entrapment; Violate Mandatory Standard', 'https://www.cpsc.gov/r',
        'Wed, 25 Nov 2026 10:00:00 GMT', 'The recalled bed rails violate the standard.']]), src('cpsc-recalls'));
    assert.equal(r[0].title, 'HOMEAL US Recalls Portable Bed Rails Due to Risk of Entrapment');
    assert.equal(r[0].category, 'Recall');
});

test('one topic per day, consumer sources first, recalls kept, fields unchanged', () => {
    const now = Date.parse('2026-12-01T18:00:00Z');
    const it = (title, agency, day, tier, category, extra = {}) => ({
        title, url: 'https://x.gov/' + encodeURIComponent(title), summary: '', agency, agencyLabel: agency,
        category, published: `2026-11-${day}T15:00:00.000Z`, tier, strong: true, ...extra,
    });
    const out = pickAlerts([
        it('Attorney General Jeff Jackson Warns North Carolinians to Watch for Charity Scams on Giving Tuesday', 'NC DOJ', 30, 3, 'Charity scams'),
        it('Attorney General Mayes Warns Arizonans About Holiday Shopping and Charity Scams', 'AZ AG', 30, 3, 'Charity scams'),
        it('How to avoid charity scams when donating this Giving Tuesday', 'FTC', 30, 1, 'Charity scams'),
        it('HOMEAL US Recalls Portable Bed Rails', 'CPSC', 25, 1, 'Recall'),
        it('YiHe-US Recalls Easymake Bed Rails', 'CPSC', 25, 1, 'Recall'),
        it('Zero Motorcycles Recalls Zero Off-Road Motorcycles', 'CPSC', 25, 1, 'Recall'),
        it('Zenara Recalls Carbon Monoxide Detectors', 'CPSC', 25, 1, 'Recall'),
    ], now);
    assert.equal(out[0].title, 'How to avoid charity scams when donating this Giving Tuesday');
    assert.equal(out.filter(a => a.category === 'Charity scams').length, 1);
    // three reserved recall slots go to three kinds of product before a second bed rail
    const recalls = out.filter(a => a.category === 'Recall').map(a => a.title);
    assert.equal(recalls.length, 4);
    assert.ok(recalls.slice(0, 3).filter(t => /Bed Rails/.test(t)).length === 1);
    assert.deepEqual(Object.keys(out[0]).sort(), ['agency', 'agencyLabel', 'category', 'published', 'summary', 'title', 'url']);
});

test('a quiet week still fills the list from weaker matches', () => {
    const out = pickAlerts([{ title: 'FTC Takes Action', url: 'https://ftc.gov/1', summary: '', agency: 'FTC', agencyLabel: 'FTC',
        category: 'Consumer news', published: '2026-09-01T00:00:00.000Z', tier: 2, strong: false }], Date.parse('2026-12-01T00:00:00Z'));
    assert.equal(out.length, 1);
});
