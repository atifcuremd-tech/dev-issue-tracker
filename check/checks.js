// Check logic for the Dev Issue Tracker. No dependencies (Node 22+ built in fetch).
// A check returns { result: 'pass' | 'fail' | 'error', lines: [...] }.
// 'error' means we could not test (site down, server error, timeout); it never reopens an issue.
// Also loaded by index.html (as window.Checks) so the app knows which audit issues are checked automatically.
(() => {

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// The websites the tracker covers; the site switch in index.html reads this list too.
// Adding a site: add it here and to the two site checks in update-11-sites.sql.
const SITES = {
  'CureMD':      { host: 'curemd.com',    home: 'https://www.curemd.com/', short: 'CM' },
  'Leap Health': { host: 'leaphealth.ai', home: 'https://leaphealth.ai/',  short: 'LH' },
};
// Where an audit row's pages live: the row's own address when it is on the issue's site, else the site's home
// (a file on a CDN or on the other site is still used on this site's pages).
function originFor(u, site) {
  const s = SITES[site], o = new URL(u);
  return !s || o.hostname === s.host || o.hostname.endsWith('.' + s.host) ? o.origin : new URL(s.home).origin;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// fetcher(url, { follow, size }) -> { status, location, url, body, size }. Throws on network error or timeout.
// size: true downloads the file to measure it in bytes (body is then empty).
function makeFetcher({ pauseMs = 300, timeoutMs = 20000 } = {}) {
  return async (url, { follow = false, size = false } = {}) => {
    if (pauseMs) await sleep(pauseMs);   // be gentle with the site
    const res = await fetch(url, { redirect: follow ? 'follow' : 'manual', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
    const loc = res.headers.get('location');
    const out = { status: res.status, location: loc ? new URL(loc, url).href : null, url: res.url || url, body: '' };
    if (size) out.size = (await res.arrayBuffer()).byteLength;
    else if (follow) out.body = await res.text();
    else await res.body?.cancel();
    return out;
  };
}

// The whole element that starts at index i (tag nesting counted), or the rest of the page if it never closes.
function elementAt(html, i) {
  const tag = /^<([a-z0-9]+)/i.exec(html.slice(i))[1];
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = i; let depth = 0, m;
  while ((m = re.exec(html))) { depth += m[1] ? -1 : 1; if (depth === 0) return html.slice(i, re.lastIndex); }
  return html.slice(i);
}

// First element after `from` whose class has a token containing `word` (skipping modal parts), or -1.
function classIndex(html, word, from) {
  const re = /<[a-z0-9]+\b[^>]*\bclass\s*=\s*["']([^"']*)["']/gi; re.lastIndex = from; let m;
  while ((m = re.exec(html))) if (m[1].split(/\s+/).some(t => t.toLowerCase().includes(word) && !/^modal/i.test(t))) return m.index;
  return -1;
}

// 'page' = everything. 'header' = the first <header> element, else the first element with "header" in its class.
// 'footer' = the first <footer> after the last </article>, else the first element with "footer" in its class there;
// ponytail: footer runs to the end of the page (sites put nothing but chrome after it); tighten if that causes noise.
function findArea(html, which) {
  if (which === 'page') return html;
  const low = html.toLowerCase();
  if (which === 'header') {
    let i = low.search(/<header[\s>]/);
    if (i < 0) i = classIndex(html, 'header', 0);
    return i < 0 ? '' : elementAt(html, i);
  }
  const from = Math.max(0, low.lastIndexOf('</article>'));
  const rel = low.slice(from).search(/<footer[\s>]/);
  const i = rel >= 0 ? from + rel : classIndex(html, 'footer', from);
  return i < 0 ? '' : html.slice(i);
}

const bare = h => h.toLowerCase().replace(/^www\./, '');
const sameSite = (a, b) => bare(new URL(a).hostname) === bare(new URL(b).hostname);
const norm = u => { const x = new URL(u); x.hash = ''; return x.href; };
const noSlash = u => norm(u).replace(/\/$/, '');

// Internal links in a piece of HTML, absolute, deduplicated, in page order.
function extractLinks(html, pageUrl) {
  const out = [];
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gis)) {
    const href = decode(m[2]).trim();
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript|sms|data):/i.test(href)) continue;
    let u; try { u = norm(new URL(href, pageUrl).href); } catch { continue; }
    if (/^https?:/.test(u) && sameSite(u, pageUrl) && !out.includes(u)) out.push(u);
  }
  return out;
}

function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (_, e) => {
    e = e.toLowerCase();
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e];
  });
}
const visibleText = html => decode(html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');

function metaValue(html, field) {
  if (field === 'title') { const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html); return m ? decode(m[1]).trim() : null; }
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (!/\bname\s*=\s*["']description["']/i.test(tag)) continue;
    const c = /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag); return c ? decode(c[2]).trim() : '';
  }
  return null;
}

const err = line => ({ result: 'error', lines: [line] });
const isDown = s => s >= 500 || s === 429;

// Load a page for checking. Returns { page } or { outcome } when the page itself is the problem.
async function loadPage(url, fetchFn) {
  let p; try { p = await fetchFn(url, { follow: true }); } catch (e) { return { outcome: err(`Could not load ${url} (${e.cause?.code || e.name})`) }; }
  if (isDown(p.status)) return { outcome: err(`${url} answered ${p.status} (server problem, not tested)`) };
  if (p.status !== 200) return { outcome: { result: 'fail', lines: [`${url} answered ${p.status}`] } };
  return { page: p };
}

// Follow redirects one hop at a time, so every hop can be shown.
async function hops(url, fetchFn, max = 10) {
  const chain = [];
  for (let u = url; chain.length < max;) {
    const r = await fetchFn(u); chain.push({ url: u, status: r.status, location: r.location });
    if (!(r.status >= 300 && r.status < 400 && r.location)) break;
    u = r.location;
  }
  return chain;
}
const showChain = c => c.map(h => `${h.url} (${h.status})`).join(' then ');

async function runCheck(type, cfg, pageUrl, fetchFn) {
  if (type === 'response') {
    let chain; try { chain = await hops(pageUrl, fetchFn); } catch (e) { return err(`Could not load ${pageUrl} (${e.cause?.code || e.name})`); }
    const first = chain[0], last = chain[chain.length - 1];
    if (isDown(last.status)) return err(`${showChain(chain)}: server problem, not tested`);
    let ok;
    if (cfg.expect === '200') ok = first.status === 200;
    else if (cfg.expect === 'gone') ok = first.status === 404 || first.status === 410;
    else ok = first.status >= 300 && first.status < 400 && chain.length === 2 && last.status === 200 && noSlash(first.location) === noSlash(cfg.target);
    const want = { '200': 'answer 200', gone: 'answer 404 or 410', redirect: `redirect in one hop to ${cfg.target}` }[cfg.expect];
    return { result: ok ? 'pass' : 'fail', lines: [`Expected ${pageUrl} to ${want}. Got: ${showChain(chain)}`] };
  }

  const { page, outcome } = await loadPage(pageUrl, fetchFn);
  if (outcome) return outcome;

  if (type === 'links') {
    const areas = cfg.areas?.length ? cfg.areas : ['page'];
    const html = areas.map(a => findArea(page.body, a)).join('\n');
    const exempt = (cfg.exempt || []).filter(Boolean).map(u => { try { return noSlash(new URL(u, pageUrl).href); } catch { return u; } });
    const links = extractLinks(html, page.url).filter(u => !exempt.includes(noSlash(u)));
    if (!links.length) return { result: 'fail', lines: [`No internal links found in ${areas.join(' and ')} of ${pageUrl}. The page layout may have changed.`] };
    const bad = [], untested = [];
    for (const u of links) {
      let r; try { r = await fetchFn(u); } catch (e) { untested.push(`${u} could not be loaded (${e.cause?.code || e.name})`); continue; }
      if (r.status === 200) continue;
      if (isDown(r.status)) untested.push(`${u} answered ${r.status} (server problem, not tested)`);
      else bad.push(r.status >= 300 && r.status < 400 ? `${u} redirects (${r.status}) to ${r.location}` : `${u} answered ${r.status}`);
    }
    const where = `links in ${areas.join(' and ')} on ${pageUrl}`;
    if (bad.length) return { result: 'fail', lines: [`${bad.length} of ${links.length} ${where}:`, ...bad, ...untested] };
    if (untested.length) return { result: 'error', lines: [`${untested.length} of ${links.length} ${where} could not be tested:`, ...untested] };
    return { result: 'pass', lines: [`All ${links.length} ${where} answer 200`] };
  }

  if (type === 'text') {
    const text = visibleText(page.body), needle = (cfg.text || '').trim();
    const found = needle !== '' && text.toLowerCase().includes(needle.toLowerCase());
    const ok = cfg.mode === 'absent' ? !found : found;
    let line = `"${needle}" ${found ? 'found' : 'not found'} on ${pageUrl}`;
    if (found) { const i = text.toLowerCase().indexOf(needle.toLowerCase()); line += `: "...${text.slice(Math.max(0, i - 60), i + needle.length + 60).trim()}..."`; }
    return { result: ok ? 'pass' : 'fail', lines: [line] };
  }

  if (type === 'meta') {
    const v = metaValue(page.body, cfg.field), want = (cfg.expected || '').trim();
    const ok = v !== null && (cfg.match === 'contains' ? v.toLowerCase().includes(want.toLowerCase()) : v === want);
    const name = cfg.field === 'title' ? 'Title' : 'Meta description';
    return { result: ok ? 'pass' : 'fail', lines: [`${name} on ${pageUrl} is ${v === null ? 'missing' : `"${v}"`}; expected it to ${cfg.match === 'contains' ? 'contain' : 'be'} "${want}"`] };
  }

  return err(`Unknown check type ${type}`);
}

// ---------- automatic checks for SEO audit issues ----------
// An audit row names its problem ("Duplicate H1", "Sitemap lists a URL that redirects; Listed twice in the sitemap").
// Each known problem has a test that looks for that same problem on the live site: 'fail' means it is still there.
// Rows whose problem needs a browser or a person (script errors, page speed, claims) stay "check by hand".

const res = (still, line) => ({ result: still ? 'fail' : 'pass', lines: [line] });
const tagsOf = (html, re) => [...html.matchAll(re)].map(m => m[0]);
function attr(tag, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:(["'])([\\s\\S]*?)\\1|([^\\s>]+))`, 'i').exec(tag);
  return m ? decode(m[2] ?? m[3]) : null;
}
const headOf = html => html.split(/<\/head>/i)[0];   // svg icons in the body have their own <title> tags
const canonicals = html => tagsOf(html, /<link\b[^>]*>/gi).filter(t => /^canonical$/i.test(attr(t, 'rel') || '')).map(t => attr(t, 'href') ?? '');
const h1Texts = html => [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map(m => visibleText(m[1]).trim());
const metaCount = (html, name) => tagsOf(html, /<meta\b[^>]*>/gi).filter(t => (attr(t, 'name') || attr(t, 'property') || '').toLowerCase() === name).length;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

async function onPage(url, f, test) {
  const { page, outcome } = await loadPage(url, f);
  return outcome || test(page.body, page);
}

// Pages the audit says use a file or link: "Used on 2 page(s): /a, /b", "On 2 page(s): /a, /b", "Linked from: /a",
// "Linked from 36 page(s): /a, /b and 32 more", "Linked from 228 pages (shared header or footer)".
// ponytail: only the pages the row names are opened; with "and 32 more" the rest are not checked.
function usedOn(ev, origin) {
  if (/shared header or footer/i.test(ev)) return [origin + '/'];
  const m = /(?:used on|linked from|\bon \d+ page)[^:]*:\s*(.+)/i.exec(ev);
  return m ? m[1].split(/,\s*/).map(s => s.replace(/\s+and \d+ more.*$/i, '').trim()).filter(s => s.startsWith('/')).map(s => origin + s) : [];
}
// ponytail: plain text search of the page HTML; a file added later by a script will not be seen.
function mentions(html, url) {
  const p = new URL(url).pathname.slice(1).toLowerCase(), low = html.toLowerCase();
  let d = p; try { d = decodeURIComponent(p); } catch {}
  return low.includes(p) || low.includes(d);
}

// The page's own stylesheets as one text, each read once per run: Elementor puts background images there.
const cssCache = new WeakMap();
async function pageCss(page, f) {
  let byUrl = cssCache.get(f); if (!byUrl) cssCache.set(f, (byUrl = new Map()));
  const hrefs = tagsOf(page.body, /<link\b[^>]*>/gi).filter(t => /stylesheet/i.test(attr(t, 'rel') || ''))
    .map(t => { try { return new URL(attr(t, 'href') || '', page.url).href; } catch { return null; } }).filter(x => x && sameSite(x, page.url));
  const texts = [];
  for (const x of hrefs) {
    if (!byUrl.has(x)) byUrl.set(x, f(x, { follow: true }).then(r => r.status === 200 ? r.body : '', () => ''));
    texts.push(await byUrl.get(x));
  }
  return texts.join('\n');
}

// A file problem is gone when the file is fine again, or when no page listed in the audit still uses it
// (in its HTML or its own stylesheets).
async function fileProblem({ u, ev, origin }, f, whatsWrong) {
  let r; try { r = await f(u, { follow: true, size: true }); } catch (e) { return err(`Could not load ${u} (${e.cause?.code || e.name})`); }
  if (isDown(r.status)) return err(`${u} answered ${r.status} (server problem, not tested)`);
  const bad = whatsWrong(r);
  if (!bad) return res(false, `${u} is fine now (${r.status}${r.size != null ? `, ${Math.round(r.size / 1024)} KB` : ''})`);
  const pages = usedOn(ev, origin);
  if (!pages.length) return res(true, `${u} ${bad}`);
  const still = [];
  for (const p of pages) {
    const { page, outcome } = await loadPage(p, f);
    if (outcome?.result === 'error') return outcome;
    if (page && (mentions(page.body, u) || mentions(await pageCss(page, f), u))) still.push(p);
  }
  return res(still.length > 0, still.length ? `${u} ${bad}. Still used on ${still.join(', ')}` : `${u} ${bad}, but no listed page or its stylesheets use it any more`);
}

// Every sitemap file of a site: /sitemap.xml and WordPress's /wp-sitemap.xml, opening sitemap indexes.
// Read once per run (per fetcher) and site. Fails when no sitemap answers 200.
const sitemapCache = new WeakMap();
function sitemapFiles(origin, f) {
  let bySite = sitemapCache.get(f); if (!bySite) sitemapCache.set(f, (bySite = new Map()));
  if (!bySite.has(origin)) bySite.set(origin, (async () => {
    const files = [], seen = new Set();
    const read = async url => {
      const r = await f(url, { follow: true });
      if (r.status !== 200 || seen.has(r.url)) return;   // /sitemap.xml may redirect to the WordPress one: read it once
      seen.add(r.url);
      const locs = [...r.body.matchAll(/<loc>([\s\S]*?)<\/loc>/gi)].map(m => decode(m[1]).trim());
      if (/<sitemapindex[\s>]/i.test(r.body)) { for (const l of locs) await read(l); } else files.push({ file: r.url, locs });
    };
    await read(origin + '/sitemap.xml'); await read(origin + '/wp-sitemap.xml');
    if (!files.length) throw new Error('no sitemap answered 200');
    return files;
  })());
  return bySite.get(origin);
}
const inSitemap = test => async (ctx, f) => {
  let files; try { files = await sitemapFiles(ctx.origin, f); } catch (e) { return err(`Could not read the sitemap (${e.message})`); }
  const per = files.map(x => x.locs.filter(l => l === ctx.u).length);
  return test(per.reduce((a, b) => a + b, 0), ctx, f, per.filter(Boolean).length);   // times listed, sitemap files listing it
};
const listed = (n, u) => `${u} is listed ${n === 0 ? 'not at all' : plural(n, 'time')} in the sitemap`;
// Missing from the sitemap is fixed when the page is listed, or the address it hands over to (its redirect target or
// its one canonical) is listed: /x with canonical /x/ is covered by /x/ in the sitemap. Exact addresses only, so a
// sitemap listing a slash variant that redirects is still caught by its own "lists a URL that redirects" row.
const missingFromSitemap = inSitemap(async (n, { u, origin }, f) => {
  if (n) return res(false, listed(n, u));
  const { page, outcome } = await loadPage(u, f);
  if (outcome) return outcome.result === 'error' ? outcome : res(true, listed(0, u));
  const cs = canonicals(page.body).map(c => { try { return new URL(c.trim(), page.url).href; } catch { return null; } });
  const to = [...new Set([page.url, ...(cs.length === 1 && cs[0] ? cs : [])])].filter(x => x !== u);
  const files = await sitemapFiles(origin, f);
  const hit = to.find(x => files.some(fl => fl.locs.includes(x)));
  // Numbered list pages (/blog/2/, /category/x/page/3/) are never in a WordPress sitemap and need not be (decided 11 Dec 2026).
  if (!hit && /\/(?:page\/)?\d+\/?$/.test(new URL(u).pathname)) return res(false, `${u} is page 2 or later of a list; sitemaps do not list those, the posts on it are listed instead`);
  return res(!hit, hit ? `${u} is not listed itself, but it hands over to ${hit} (${hit === page.url ? 'redirect' : 'canonical'}), which is listed in the sitemap`
    : `${listed(0, u)}${to.length ? `, nor is ${to.join(' or ')}` : ''}`);
});
const listedAnd = statusTest => inSitemap(async (n, { u }, f) => {
  if (!n) return res(false, listed(0, u));
  let r; try { r = await f(u); } catch (e) { return err(`Could not load ${u} (${e.cause?.code || e.name})`); }
  if (isDown(r.status)) return err(`${u} answered ${r.status} (server problem, not tested)`);
  return res(statusTest(r.status), `${listed(n, u)} and answers ${r.status}${r.location ? ' to ' + r.location : ''}`);
});

// "Same title as /other", "Same as /other", 'Title "..." also on /other' -> is it still the same as the other page's?
const sameAs = field => async ({ u, ev, origin }, f) => {
  const m = /(?:same (?:\w+ )?as|also on) (\/[^\s,;"]+)/i.exec(ev);
  if (!m) return err('The audit row does not say which page it duplicates');
  const other = origin + m[1].replace(/\.$/, ''), name = field === 'title' ? 'title' : 'meta description';
  const a = await loadPage(u, f); if (a.outcome) return a.outcome;
  let b; try { b = await f(other, { follow: true }); } catch (e) { return err(`Could not load ${other} (${e.cause?.code || e.name})`); }
  if (isDown(b.status)) return err(`${other} answered ${b.status} (server problem, not tested)`);
  if (noSlash(b.url) === noSlash(a.page.url)) return res(false, `${other} now redirects to ${u}`);
  const mine = metaValue(a.page.body, field), theirs = b.status === 200 ? metaValue(b.body, field) : null;
  if (mine === null) return res(true, `${u} has no ${name}`);
  const same = theirs !== null && mine.toLowerCase() === theirs.toLowerCase();
  return res(same, same ? `${u} and ${other} still share the ${name} "${mine}"` : `${u} has its own ${name} now: "${mine}"`);
};
const titleLen = (tooLong, limit) => ({ u }, f) => onPage(u, f, h => {
  const t = metaValue(h, 'title');
  return res(t === null || (tooLong ? t.length > limit : t.length < limit), t === null ? `${u} has no title` : `Title on ${u} is ${t.length} characters: "${t}"`);
});
const imgDims = needLazy => ({ u }, f) => onPage(u, f, h => {
  const imgs = tagsOf(h, /<img\b[^>]*>/gi);
  const missing = imgs.filter(t => attr(t, 'width') === null || attr(t, 'height') === null).length;
  const lazy = imgs.filter(t => (attr(t, 'loading') || '').toLowerCase() === 'lazy').length;
  return res(missing > 0 || (needLazy && lazy === 0), `${missing} of ${plural(imgs.length, '<img> tag')} on ${u} lack width and height; ${lazy} use loading="lazy"`);
});
const canon = (test, what) => ({ u }, f) => onPage(u, f, h => {
  const cs = canonicals(h);
  return res(test(cs), `${u}: ${plural(cs.length, 'canonical tag')}${cs.length ? ': ' + cs.map(c => `"${c}"`).join(', ') : ''}${what ? ` (${what})` : ''}`);
});
const sameUrl = (a, b) => { try { return noSlash(a) === noSlash(b); } catch { return false; } };
// Fixed when the page has one canonical equal to its own address, or the page now redirects elsewhere.
const selfCanonical = ({ u }, f) => onPage(u, f, (h, page) => {
  if (!sameUrl(page.url, u)) return res(false, `${u} now redirects to ${page.url}`);
  const cs = canonicals(h).map(c => { try { return new URL(c.trim(), page.url).href; } catch { return c; } });
  return res(!(cs.length === 1 && sameUrl(cs[0], page.url)), `${u}: ${plural(cs.length, 'canonical tag')}${cs.length ? ': ' + cs.join(', ') : ''}`);
});
const imgTags = h => tagsOf(h, /<img\b[^>]*>/gi);
// Schema.org types in the page's JSON-LD, including arrays and @graph entries.
const ldTypes = h => tagsOf(h, /<script\b[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi)
  .flatMap(b => [...b.matchAll(/"@type"\s*:\s*(\[[^\]]*\]|"[^"]*")/g)].flatMap(m => (m[1].match(/"[^"]*"/g) || []).map(s => s.slice(1, -1))));
const schemaCheck = (re, want) => ({ u }, f) => onPage(u, f, h => {
  const t = ldTypes(h); return res(!t.some(x => re.test(x)), `Schema types on ${u}: ${t.join(', ') || 'none'} (looking for ${want})`);
});
// ponytail: reads the robots meta tag only; an X-Robots-Tag response header is not seen.
const noindex = h => tagsOf(headOf(h), /<meta\b[^>]*>/gi).some(t => /^(robots|googlebot)$/i.test(attr(t, 'name') || '') && /noindex/i.test(attr(t, 'content') || ''));
const BANNED = /\b(?:streamlin|optimi[sz]|seamless|leverag)\w*/gi;   // brand rule: words the copy must not use (same pattern as the audit)
const bannedIn = s => [...new Set((s.match(BANNED) || []).map(w => w.toLowerCase()))];
const bannedCheck = (pick, where) => ({ u }, f) => onPage(u, f, h => {
  const w = bannedIn(pick(h)); return res(w.length > 0, w.length ? `${where} of ${u} uses: ${w.join(', ')}` : `No banned word in the ${where.toLowerCase()} of ${u}`);
});
const status = test => async ({ u }, f) => {
  let r; try { r = await f(u); } catch (e) { return err(`Could not load ${u} (${e.cause?.code || e.name})`); }
  return test(r, `${u} answers ${r.status}${r.location ? ' to ' + r.location : ''}`);
};

// robots.txt as groups: [{ agents: ['bingbot'], rules: [['disallow', '/']] }]. User-agent lines in a row share a group.
function robotsGroups(txt) {
  const groups = []; let g = null, agentLine = false;
  for (const raw of txt.split(/\r?\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(raw.replace(/#.*/, '')); if (!m) continue;
    const k = m[1].toLowerCase();
    if (k === 'user-agent') { if (!agentLine) groups.push(g = { agents: [], rules: [] }); g.agents.push(m[2].toLowerCase()); agentLine = true; }
    else { agentLine = false; if (g) g.rules.push([k, m[2]]); }
  }
  return groups;
}
const robots = test => async ({ origin }, f) => {
  const url = origin + '/robots.txt';
  let r; try { r = await f(url, { follow: true }); } catch (e) { return err(`Could not load ${url} (${e.cause?.code || e.name})`); }
  if (isDown(r.status)) return err(`${url} answered ${r.status} (server problem, not tested)`);
  const txt = r.status === 200 ? r.body : '';
  return test(robotsGroups(txt), txt);
};
const disallows = (g, path) => g.rules.some(([k, v]) => k === 'disallow' && v === path);
const AI_BOTS = ['gptbot', 'oai-searchbot', 'chatgpt-user', 'claudebot', 'claude-searchbot', 'perplexitybot', 'google-extended', 'applebot-extended'];

const AUTO = {
  'Duplicate H1': ({ u }, f) => onPage(u, f, h => { const n = h1Texts(h).length; return res(n > 1, `${plural(n, 'H1 tag')} on ${u}`); }),
  'Empty H1': ({ u }, f) => onPage(u, f, h => {
    const t = h1Texts(h), empty = t.filter(x => !x).length;
    return res(!t.length || empty > 0, `${u}: ${plural(t.length, 'H1 tag')}, ${empty} empty`);
  }),
  'Title over 65 characters': titleLen(true, 65),
  'Title under 30 characters': titleLen(false, 30),
  'Title shared with other pages': sameAs('title'),
  'Description over 160 characters': ({ u }, f) => onPage(u, f, h => {
    const d = metaValue(h, 'description');
    return res(!d || d.length > 160, d ? `Meta description on ${u} is ${d.length} characters` : `${u} has no meta description`);
  }),
  'Description shared with other pages': sameAs('description'),
  'No JSON-LD': ({ u }, f) => onPage(u, f, h => { const n = tagsOf(h, /<script\b[^>]*application\/ld\+json[^>]*>/gi).length; return res(!n, `${plural(n, 'JSON-LD block')} on ${u}`); }),
  'No visible FAQ section': ({ u }, f) => onPage(u, f, h => {
    const faq = [...h.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)].some(m => /faq|frequently asked/i.test(visibleText(m[1])));
    return res(!faq, `${faq ? 'An' : 'No'} FAQ heading on ${u}`);
  }),
  'Open Graph tags missing': ({ u }, f) => onPage(u, f, h => {
    const t = metaCount(h, 'og:title'), i = metaCount(h, 'og:image');
    return res(!t || !i, `${u}: og:title ${t ? 'present' : 'missing'}, og:image ${i ? 'present' : 'missing'}`);
  }),
  'Phone link not in +1 format': ({ u }, f) => onPage(u, f, h => {
    const tels = tagsOf(h, /<a\b[^>]*>/gi).map(t => attr(t, 'href') || '').filter(x => /^tel:/i.test(x));
    const bad = tels.filter(t => !/^tel:\+1\d{10}$/i.test(t.replace(/[\s().-]/g, '')));
    return res(bad.length > 0, bad.length ? `Phone links not in +1 format on ${u}: ${[...new Set(bad)].join(', ')}` : `All ${plural(tels.length, 'phone link')} on ${u} use +1`);
  }),
  'Images without dimensions': imgDims(false),
  'Images without dimensions and no lazy-loading': imgDims(true),
  'Image over 250 KB': (ctx, f) => fileProblem(ctx, f, r => r.status !== 200 ? `answers ${r.status}` : r.size > 250 * 1024 ? `is ${Math.round(r.size / 1024)} KB` : ''),
  'Broken image or file': (ctx, f) => fileProblem(ctx, f, r => r.status === 200 ? '' : `answers ${r.status}`),
  'Broken font': (ctx, f) => AUTO['Broken image or file'](ctx, f),
  'Broken script': (ctx, f) => AUTO['Broken image or file'](ctx, f),
  'Broken internal link': (ctx, f) => AUTO['Broken image or file'](ctx, f),
  'Third-party request fails': (ctx, f) => AUTO['Broken image or file'](ctx, f),
  'Linked live page missing from the sitemap': missingFromSitemap,
  'Listed twice in the sitemap': inSitemap((n, { u }) => res(n > 1, listed(n, u))),
  'PDF listed in the HTML sitemap': inSitemap((n, { u }) => res(n > 0, listed(n, u))),
  'Sitemap lists a URL that redirects': listedAnd(s => s >= 300 && s < 400),
  'Sitemap lists a page that returns 404': listedAnd(s => s === 404 || s === 410),
  'Canonical URL padded with spaces': canon(cs => cs.some(c => c !== c.trim()), 'spaces around the address'),
  'No canonical tag': canon(cs => !cs.length),
  'Two canonical tags, one pointing to a different page': canon(cs => cs.length > 1),
  'Empty canonical tag before the real one': canon(cs => cs.some(c => !c.trim()), 'an empty one counts as the problem'),
  'Duplicate head tags from the state page template': ({ u }, f) => onPage(u, f, h => {
    const head = headOf(h), t = (head.match(/<title[\s>]/gi) || []).length, d = metaCount(head, 'description'), c = canonicals(head).length;
    return res(t > 1 || d > 1 || c > 1, `Head of ${u}: ${plural(t, 'title')}, ${plural(d, 'meta description')}, ${plural(c, 'canonical tag')}`);
  }),
  'Internal link points to a URL that redirects': async ({ u, ev, origin }, f) => {
    let r; try { r = await f(u); } catch (e) { return err(`Could not load ${u} (${e.cause?.code || e.name})`); }
    if (isDown(r.status)) return err(`${u} answered ${r.status} (server problem, not tested)`);
    if (!(r.status >= 300 && r.status < 400)) return res(false, `${u} answers ${r.status} directly now`);
    const pages = usedOn(ev, origin), still = [];
    for (const p of pages) {
      const { page, outcome } = await loadPage(p, f);
      if (outcome?.result === 'error') return outcome;
      if (page && extractLinks(page.body, page.url).includes(norm(u))) still.push(p);
    }
    return res(still.length > 0 || !pages.length, `${u} redirects to ${r.location}. ${still.length ? 'Still linked from ' + still.join(', ') : pages.length ? 'No listed page links to it any more' : ''}`.trim());
  },
  // O8 rows: a menu link in the shared header wraps its label in <h4>.
  'Change <h4> to <span class="menu-title">': ({ cols, origin }, f) => onPage(origin + '/', f, (h, page) => {
    const want = noSlash(cols['Link URL']);
    const hits = [...h.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].filter(m => {
      const href = attr(' ' + m[1], 'href'); try { return href && noSlash(new URL(href, page.url).href) === want; } catch { return false; }
    });
    const bad = hits.some(m => /<h4[\s>]/i.test(m[2]));
    return res(bad, hits.length ? `Menu link to ${want} ${bad ? 'still has its label in <h4>' : 'no longer uses <h4>'}` : `No link to ${want} on the homepage any more`);
  }),

  // ---- leaphealth.ai audit wording (Nov 2026). Rows that need Search Console, a browser or a person stay by hand. ----
  'robots.txt blocks Bingbot from the whole site': robots(gs => {
    const bad = gs.some(g => g.agents.includes('bingbot') && disallows(g, '/'));
    return res(bad, `robots.txt ${bad ? 'still has' : 'has no'} bingbot group with Disallow: /`);
  }),
  'robots.txt has no Sitemap line': robots((gs, txt) => { const has = /^\s*sitemap\s*:/im.test(txt); return res(!has, `robots.txt ${has ? 'has' : 'has no'} Sitemap: line`); }),
  '/email-signatures/ is only blocked for Bingbot': robots(gs => {
    const bad = gs.some(g => g.agents.includes('bingbot') && disallows(g, '/email-signatures/')) && !gs.some(g => g.agents.includes('*') && disallows(g, '/email-signatures/'));
    return res(bad, bad ? 'Only the bingbot group disallows /email-signatures/' : 'Disallow: /email-signatures/ is no longer limited to bingbot');
  }),
  'No AI search crawler is named': robots(gs => {
    const named = AI_BOTS.filter(b => gs.some(g => g.agents.includes(b)));
    return res(!named.length, named.length ? `robots.txt names ${named.join(', ')}` : `robots.txt names none of ${AI_BOTS.join(', ')}`);
  }),
  'No llms.txt file': async ({ u }, f) => {
    let r; try { r = await f(u, { follow: true }); } catch (e) { return err(`Could not load ${u} (${e.cause?.code || e.name})`); }
    if (isDown(r.status)) return err(`${u} answered ${r.status} (server problem, not tested)`);
    const ok = r.status === 200 && !/^\s*</.test(r.body);   // a 200 HTML page is not an llms.txt file
    return res(!ok, `${u} answers ${r.status}${r.status === 200 && !ok ? ' with an HTML page' : ''}`);
  },
  'Author ID query returns a server error': status((r, line) => res(r.status >= 500, line)),   // here the server error is the problem itself
  'Canonical points to a different page': selfCanonical,
  'Canonical points to the old URL, which redirects back to this page': selfCanonical,
  'Two title tags': ({ u }, f) => onPage(u, f, h => { const n = (headOf(h).match(/<title[\s>]/gi) || []).length; return res(n > 1, `${plural(n, 'title tag')} in the head of ${u}`); }),
  'Canonical declared twice': canon(cs => cs.length > 1),
  'Robots meta repeated': ({ u }, f) => onPage(u, f, h => { const n = metaCount(headOf(h), 'robots'); return res(n > 1, `${plural(n, 'robots meta tag')} on ${u}`); }),
  'More than one H1': (ctx, f) => AUTO['Duplicate H1'](ctx, f),
  'No H1': ({ u }, f) => onPage(u, f, h => { const n = h1Texts(h).length; return res(!n, `${plural(n, 'H1 tag')} on ${u}`); }),
  'Title over 60 characters': titleLen(true, 60),
  'Dated year in title or H1': ({ u }, f) => onPage(u, f, h => {   // the current year is allowed
    const old = [...new Set([metaValue(h, 'title') || '', ...h1Texts(h)].join(' ').match(/\b20\d\d\b/g) || [])].filter(y => +y < new Date().getFullYear());
    return res(old.length > 0, old.length ? `Title or H1 on ${u} names ${old.join(', ')}` : `No past year in the title or H1 of ${u}`);
  }),
  // Same fields the Leap audit scanned (crawl.py): every title, every meta description, and the H1 and H2 headings.
  'Banned word in title, H1 or description': bannedCheck(h => [
    ...[...headOf(h).matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map(m => visibleText(m[1])),
    ...tagsOf(h, /<meta\b[^>]*>/gi).filter(t => (attr(t, 'name') || '').toLowerCase() === 'description').map(t => attr(t, 'content') || ''),
    ...[...h.matchAll(/<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map(m => visibleText(m[2]))].join(' '), 'Titles, descriptions, H1 and H2'),
  'Banned words in the body copy': bannedCheck(h => visibleText(h), 'Page text'),   // the audit read all page text except scripts and styles
  'No meta description': ({ u }, f) => onPage(u, f, h => { const d = metaValue(h, 'description'); return res(!d, d ? `Meta description on ${u} is ${d.length} characters` : `${u} has no meta description`); }),
  'Description under 70 characters': ({ u }, f) => onPage(u, f, h => {
    const d = metaValue(h, 'description'); return res(!d || d.length < 70, d ? `Meta description on ${u} is ${d.length} characters` : `${u} has no meta description`);
  }),
  'Same title as another live page': sameAs('title'),
  'Blog post has no Article schema': schemaCheck(/Article$|^BlogPosting$/, 'Article or BlogPosting'),
  'Home page has no Organization or SoftwareApplication schema': schemaCheck(/Organization$|^SoftwareApplication$/, 'Organization or SoftwareApplication'),
  'Empty heading tags': ({ u }, f) => onPage(u, f, h => {
    const n = [...h.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].filter(m => !visibleText(m[2]).trim()).length;
    return res(n > 0, `${plural(n, 'empty heading tag')} on ${u}`);
  }),
  'Images without alt text': ({ u }, f) => onPage(u, f, h => {
    const imgs = imgTags(h), n = imgs.filter(t => attr(t, 'alt') === null).length;
    return res(n > 0, `${n} of ${plural(imgs.length, '<img> tag')} on ${u} have no alt attribute`);
  }),
  'No lazy loading': ({ u }, f) => onPage(u, f, h => {
    const imgs = imgTags(h), n = imgs.filter(t => (attr(t, 'loading') || '').toLowerCase() === 'lazy').length;
    return res(imgs.length > 0 && !n, `${n} of ${plural(imgs.length, '<img> tag')} on ${u} use loading="lazy"`);
  }),
  'Image file over 250 KB': (ctx, f) => AUTO['Image over 250 KB'](ctx, f),
  'Media file over 250 KB': (ctx, f) => AUTO['Image over 250 KB'](ctx, f),
  'Internal link is broken': (ctx, f) => AUTO['Broken image or file'](ctx, f),
  'Stylesheet is broken': (ctx, f) => AUTO['Broken image or file'](ctx, f),
  'Indexable page missing from the sitemap': (ctx, f) => AUTO['Linked live page missing from the sitemap'](ctx, f),
  'Sitemap lists a draft, test, thank you or attachment page': inSitemap((n, { u }) => res(n > 0, listed(n, u))),
  'Listed in both sitemaps': inSitemap((n, { u }, f, files) => res(files > 1, `${u} is in ${plural(files, 'sitemap file')}`)),
  'Sitemap lists a noindex page': inSitemap((n, { u }, f) => !n ? res(false, listed(0, u))
    : onPage(u, f, h => res(noindex(h), `${listed(n, u)}; the page ${noindex(h) ? 'has' : 'has no'} noindex`))),
  'Static sitemap file is out of date and competes with the WordPress sitemap': status((r, line) => isDown(r.status) ? err(line) : res(r.status === 200, line)),
  // Fixed when the page is gone or redirects, or shows noindex and is not in the sitemap.
  'Draft, test, thank you or attachment page is public and indexable': async (ctx, f) => {
    const { u } = ctx;
    let r; try { r = await f(u, { follow: true }); } catch (e) { return err(`Could not load ${u} (${e.cause?.code || e.name})`); }
    if (isDown(r.status)) return err(`${u} answered ${r.status} (server problem, not tested)`);
    if (r.status !== 200) return res(false, `${u} answers ${r.status}`);
    if (!sameUrl(r.url, u)) return res(false, `${u} now redirects to ${r.url}`);
    if (!noindex(r.body)) return res(true, `${u} answers 200 with no noindex`);
    return inSitemap(n => res(n > 0, `${u} has noindex; ${listed(n, u)}`))(ctx, f);
  },
};

const auditCols = issue => Object.fromEntries(issue?.audit?.columns || []);
const partsOf = issue => { const c = auditCols(issue); return (c.Problem || c['Change or keep'] || '').split(/;\s*/).map(p => p.replace(/\s*\([^)]*\)$/, '').trim()).filter(Boolean); };
// A large file on another domain (a video thumbnail on a CDN) is often loaded by a script the HTML does not show,
// so "no page uses it any more" can't be told without a browser: those rows stay by hand.
const SIZE = ['Image over 250 KB', 'Image file over 250 KB', 'Media file over 250 KB'];
const offSite = (url, site) => { try { return new URL(url).origin !== originFor(url, site); } catch { return false; } };
// The audit problem when every part of it can be tested automatically, else null.
function autoProblem(issue) {
  const c = auditCols(issue), parts = partsOf(issue), url = c['URL or location'] || c['Link URL'] || '';
  if (parts.some(p => SIZE.includes(p)) && offSite(url, issue.site)) return null;
  return parts.length && /^https?:\/\//.test(url) && parts.every(p => AUTO[p]) ? (c.Problem || c['Change or keep']) : null;
}
async function runAuto(issue, f) {
  const c = auditCols(issue), u = (c['URL or location'] || '').trim();
  const ctx = { cols: c, u, ev: c['Current value / evidence'] || '', origin: originFor(u || c['Link URL'], issue.site) };
  const outs = [];
  for (const p of partsOf(issue)) outs.push(await AUTO[p](ctx, f));
  return outs;
}

// An issue's result across all its pages: any fail -> fail, else any error -> error, else pass.
async function runIssue(issue, fetchFn) {
  const outs = [];
  if (issue.check_type === 'manual' && autoProblem(issue)) outs.push(...await runAuto(issue, fetchFn));
  else {
    const pages = (issue.pages || []).filter(Boolean);
    if (!pages.length) return { result: 'error', detail: 'No pages listed on this issue' };
    for (const p of pages) outs.push(await runCheck(issue.check_type, issue.check_config || {}, p, fetchFn));
  }
  const result = outs.some(o => o.result === 'fail') ? 'fail' : outs.some(o => o.result === 'error') ? 'error' : 'pass';
  return { result, detail: outs.flatMap(o => o.lines).join('\n') };
}

// Run everything once; wait once; rerun only the failures. The second result is final (avoids false alarms).
async function withRetry(items, runFn, waitFn) {
  const out = [];
  for (const it of items) out.push({ item: it, outcome: await runFn(it) });
  const failed = out.filter(o => o.outcome.result === 'fail');
  if (failed.length) { await waitFn(); for (const o of failed) o.outcome = await runFn(o.item); }
  return out;
}

const api = { makeFetcher, findArea, extractLinks, sameSite, runCheck, runIssue, withRetry, autoProblem, AUTO, SITES, originFor };
if (typeof module !== 'undefined') module.exports = api; else window.Checks = api;
})();
