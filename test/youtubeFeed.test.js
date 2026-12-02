const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const yt = require('../lib/youtubeFeed');

// Recorded Dec 1, 2026 from the Rossen Reports channel's uploads playlists.
const read = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const videos = yt.parseFeed(read('youtube-uulf.xml'));
const live   = yt.parseFeed(read('youtube-uulv.xml'));
const shorts = yt.parseFeed(read('youtube-uush.xml'));

test('reads the long-form and live playlists, never Shorts', () => {
    assert.deepEqual(yt.feedUrls('UC7PYy5Tx1WhbnGKc3KJeRKw'), [
        'https://www.youtube.com/feeds/videos.xml?playlist_id=UULF7PYy5Tx1WhbnGKc3KJeRKw',
        'https://www.youtube.com/feeds/videos.xml?playlist_id=UULV7PYy5Tx1WhbnGKc3KJeRKw',
    ]);
    const merged = new Set(yt.mergeFeeds([videos, live]).map(v => v.id));
    assert.equal(shorts.length, 15);
    assert.ok(shorts.every(s => !merged.has(s.id)));
});

test('parses each entry on its own: id, decoded title, its own date', () => {
    assert.equal(videos.length, 15);
    assert.deepEqual(videos[0], { id: 'HQXQec8Emw4', title: '50 INSANE Amazon Deals — Cyber Monday 2026!', published: '2026-11-28T22:05:32+00:00' });
    assert.equal(videos[1].title, 'Black Friday Is STILL ON — 50 NEW Amazon & Walmart Deals!');
    assert.ok(live.some(v => v.title === 'CREDIT CARD ALERT — This NEW "Card Declined" Scam Steals EVERYTHING!'));
});

test('merges newest first without duplicates', () => {
    const merged = yt.mergeFeeds([videos, live, videos]);
    assert.equal(merged.length, 30);
    assert.equal(merged[0].id, '2GoOnkLWLcY');  // the Cyber Monday live replay, Nov 30
    for (let i = 1; i < merged.length; i++) assert.ok(merged[i - 1].published >= merged[i].published);
});

test('reads a premiere start time only while it is still upcoming', () => {
    const page = up => `{"isUpcoming":${up},"scheduledStartTime":"1796248800"}`;
    assert.equal(yt.parsePremiere(page(true)), '2026-12-02T22:00:00.000Z');
    assert.equal(yt.parsePremiere(page(false)), '');
    assert.equal(yt.parsePremiere('<html>an ordinary video</html>'), '');
});
