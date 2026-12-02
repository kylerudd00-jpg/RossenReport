// YouTube's public Atom feeds, long-form only.
//
// Every channel has hidden playlists built from its uploads: "UULF" + the
// channel id (minus its "UC") holds regular videos, "UULV" holds live streams
// and premieres, "UUSH" holds Shorts. Reading the first two and never the
// third keeps Shorts off the site without needing the Data API.

function feedUrls(channelId) {
    const base = channelId.replace(/^UC/, '');
    return ['UULF', 'UULV'].map(p => `https://www.youtube.com/feeds/videos.xml?playlist_id=${p}${base}`);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s) {
    return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
        if (e[0] !== '#') return ENTITIES[e] || m;
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    });
}

// One object per <entry>, so a missing field can never shift the others.
function parseFeed(xml) {
    return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
        const get = re => (e.match(re) || [])[1] || '';
        return {
            id:        get(/<yt:videoId>([^<]+)<\/yt:videoId>/),
            title:     decode(get(/<media:title>([^<]*)<\/media:title>/)).trim() || 'Episode',
            published: get(/<published>([^<]+)<\/published>/),
        };
    }).filter(v => v.id);
}

// Newest first, each video once.
function mergeFeeds(lists) {
    const seen = new Set();
    return lists.flat()
        .filter(v => !seen.has(v.id) && seen.add(v.id))
        .sort((a, b) => (Date.parse(b.published) || 0) - (Date.parse(a.published) || 0));
}

// The feeds list a scheduled premiere as soon as it is set up, but not when it
// starts. The watch page does: this returns that start time (ISO) while the
// video is still upcoming, and '' once it has started or for a normal video.
function parsePremiere(html) {
    if (!/"isUpcoming":true/.test(html)) return '';
    const secs = Number((html.match(/"scheduledStartTime":"(\d+)"/) || [])[1]);
    return secs ? new Date(secs * 1000).toISOString() : '';
}

module.exports = { feedUrls, parseFeed, mergeFeeds, parsePremiere };
