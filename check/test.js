// Run: node check/test.js   (no network needed, uses a local test server)
const http = require('http');
const assert = require('assert');
const C = require('./checks');

const pages = {
  '/good': `<html><head><title>Good page</title><meta content="About us" name="description"></head><body>
    <header><a href="/a">A</a><a href="#top">top</a><a href="mailto:x@y.com">m</a><a href="tel:1">t</a>
      <a href="javascript:void(0);">j</a><a href="https://other.example/x">ext</a></header>
    <main><a href="/moved">in body, not checked</a><p>Founded in 1997 &amp; still going</p></main>
    <div class="mt60 bg_footer"><a href="/b">B</a><a href="/a#x">A again</a></div></body></html>`,
  '/bad': `<html><body><header><a href="/a">A</a><a href="/moved">M</a><a href="/missing">X</a><a href="/login">L</a></header>
    <article><header><a href="/moved">article header, ignored</a></header><footer><a href="/moved">article footer, ignored</a></footer></article>
    <footer class="site"><a href="/moved">M</a></footer><p>We are 25 years old. Ã¢â‚¬â„¢</p></body></html>`,
  '/flaky-links': '<header><a href="/a">A</a><a href="/down">D</a></header>',
  '/a': 'ok', '/b': 'ok', '/c': 'ok',
  // audit (automatic) checks
  '/': '<header><a href="/a" role="menuitem"><h4>Menu A</h4></a><a href="/b"><span class="menu-title">B</span></a></header><a href="/moved">old link</a>',
  '/two-h1': '<html><head><title>Same title here</title></head><body><h1>One</h1><h1>Two</h1><img src="/x.png" width="1" height="1"><img src="/big.png"></body></html>',
  '/one-h1': '<html><head><title>Same title here</title><link rel="canonical" href=" /one-h1 "></head><body><svg><title>icon</title></svg><h1>One</h1></body></html>',
  '/uses-missing': '<img src="../assets/missing.png">',
  '/sitemap.xml': '<urlset><url><loc>BASE/moved</loc></url><url><loc>BASE/a</loc></url><url><loc>BASE/a</loc></url></urlset>',
  '/big.png': 'x'.repeat(300 * 1024), '/small.png': 'x'.repeat(1000),
  // leaphealth.ai audit wording
  '/robots.txt': 'User-agent: *\nAllow: /\n\nUser-agent: bingbot\nDisallow: /\nDisallow: /email-signatures/\n',
  '/wp-sitemap.xml': '<sitemapindex><sitemap><loc>BASE/wp-sitemap-posts-1.xml</loc></sitemap></sitemapindex>',
  '/wp-sitemap-posts-1.xml': '<urlset><url><loc>BASE/a</loc></url><url><loc>BASE/noindex-page</loc></url><url><loc>BASE/draft</loc></url></urlset>',
  '/noindex-page': '<html><head><title>Hidden</title><meta name="robots" content="noindex, follow"></head><body>x</body></html>',
  '/noindex-unlisted': '<html><head><title>Hidden</title><meta name="robots" content="noindex"></head><body>x</body></html>',
  '/draft': '<html><head><title>Thank You</title></head><body>thanks</body></html>',
  '/dup-head': '<html><head><title>A</title><title>B</title><link rel="canonical" href="/dup-head"><link rel="canonical" href="/dup-head"><meta name="robots" content="index"><meta name="robots" content="noindex"></head><body></body></html>',
  '/canon-other': '<html><head><link rel="canonical" href="/a"></head><body></body></html>',
  '/canon-self': '<html><head><link rel="canonical" href="/canon-self/"></head><body></body></html>',
  '/c/2/': '<html><head><link rel="canonical" href="/c/2/"></head><body>older posts</body></html>',
  '/doctors-1/': '<html><head><link rel="canonical" href="/doctors-1/"></head><body>x</body></html>',
  '/dated': '<html><head><title>2025 Trends to Optimize</title><meta name="description" content="We streamline things"></head><body><h1>Trends</h1><p>Seamless work</p></body></html>',
  '/this-year': `<html><head><title>${new Date().getFullYear()} Trends</title></head><body><h1>Trends</h1></body></html>`,
  '/head-only': '<html><head><title>Plain</title><title>Optimize it</title></head><body><h1>Plain</h1></body></html>',
  '/h2-only': '<html><head><title>Plain</title><meta name="description" content="Plain words"></head><body><h1>Plain</h1><h2>Access made seamless</h2><h3>Optimize later</h3></body></html>',
  '/schema': '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"BlogPosting"},{"@type":["MedicalOrganization","Brand"]}]}</script><h2></h2><h3> <span></span> </h3><img src="/a.png" alt="" loading="lazy">',
  '/same-desc': '<html><head><meta name="description" content="About us"></head></html>',
  '/uses-in-css': '<html><head><link rel="stylesheet" href="/site.css?ver=2"></head><body><div class="hero"></div></body></html>',
  '/site.css?ver=2': '.hero { background-image: url("/big.png"); }',
};
function handler(req, res) {
  const p = req.url;
  if (p === '/author-500') { res.writeHead(500); return res.end(); }
  if (p === '/moved') { res.writeHead(301, { location: '/a' }); return res.end(); }
  if (p === '/login') { res.writeHead(302, { location: '/c' }); return res.end(); }
  if (p === '/two-hops') { res.writeHead(301, { location: '/moved' }); return res.end(); }
  if (p === '/gone') { res.writeHead(410); return res.end(); }
  if (p === '/down') { res.writeHead(503); return res.end(); }
  if (!(p in pages)) { res.writeHead(404); return res.end('nope'); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(pages[p]);
}

(async () => {
  const server = http.createServer(handler).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const f = C.makeFetcher({ pauseMs: 0 });

  // area finding
  assert.ok(C.findArea(pages['/good'], 'footer').includes('/b'), 'footer by class when no <footer> tag');
  assert.ok(!C.findArea(pages['/good'], 'footer').includes('/moved'), 'footer area excludes body');
  const badFooter = C.findArea(pages['/bad'], 'footer');
  assert.ok(badFooter.includes('class="site"') && !badFooter.includes('article footer'), 'page footer after last </article>');
  assert.ok(!C.findArea(pages['/bad'], 'header').includes('article header'), 'first header only');

  // link extraction: internal only, skips #, mailto, tel, javascript, dedupes ignoring #hash
  const links = C.extractLinks(C.findArea(pages['/good'], 'header') + C.findArea(pages['/good'], 'footer'), base + '/good');
  assert.deepStrictEqual(links, [base + '/a', base + '/b']);
  assert.ok(C.sameSite('https://curemd.com/x', 'https://www.curemd.com/'), 'www and non www are the same site');

  // links check
  let r = await C.runCheck('links', { areas: ['header', 'footer'] }, base + '/good', f);
  assert.strictEqual(r.result, 'pass', r.lines.join('\n'));
  r = await C.runCheck('links', { areas: ['header', 'footer'], exempt: [base + '/login/'] }, base + '/bad', f);
  assert.strictEqual(r.result, 'fail');
  assert.ok(r.lines.some(l => l.includes('/moved') && l.includes('301') && l.includes(base + '/a')), r.lines.join('\n'));
  assert.ok(r.lines.some(l => l.includes('/missing') && l.includes('404')));
  assert.ok(!r.lines.some(l => l.includes('/login')), 'exempt link ignored (trailing slash tolerant)');
  assert.strictEqual(r.lines.filter(l => l.includes('/moved')).length, 1, 'same link reported once');
  assert.strictEqual((await C.runCheck('links', { areas: ['header'] }, base + '/flaky-links', f)).result, 'error', 'a link with a server error is untested, not broken');

  // response check
  assert.strictEqual((await C.runCheck('response', { expect: '200' }, base + '/a', f)).result, 'pass');
  assert.strictEqual((await C.runCheck('response', { expect: 'redirect', target: base + '/a' }, base + '/moved', f)).result, 'pass');
  r = await C.runCheck('response', { expect: 'redirect', target: base + '/a' }, base + '/two-hops', f);
  assert.strictEqual(r.result, 'fail'); assert.ok(r.lines.join(' ').includes('/moved'), 'shows every hop');
  assert.strictEqual((await C.runCheck('response', { expect: 'gone' }, base + '/gone', f)).result, 'pass');
  assert.strictEqual((await C.runCheck('response', { expect: '200' }, base + '/down', f)).result, 'error', '5xx is error, not fail');

  // text check (visible text, entities decoded, case insensitive)
  assert.strictEqual((await C.runCheck('text', { text: 'founded in 1997 & still', mode: 'contains' }, base + '/good', f)).result, 'pass');
  assert.strictEqual((await C.runCheck('text', { text: '25 years', mode: 'absent' }, base + '/bad', f)).result, 'fail');
  assert.strictEqual((await C.runCheck('text', { text: 'Ã¢â‚¬', mode: 'absent' }, base + '/bad', f)).result, 'fail');
  assert.strictEqual((await C.runCheck('text', { text: 'moved', mode: 'absent' }, base + '/good', f)).result, 'pass', 'href text is not visible text');

  // meta check
  assert.strictEqual((await C.runCheck('meta', { field: 'title', expected: 'Good page', match: 'exact' }, base + '/good', f)).result, 'pass');
  assert.strictEqual((await C.runCheck('meta', { field: 'description', expected: 'about', match: 'contains' }, base + '/good', f)).result, 'pass');
  assert.strictEqual((await C.runCheck('meta', { field: 'title', expected: 'Other', match: 'exact' }, base + '/good', f)).result, 'fail');

  // page problems: missing page is a fail, server error or no connection is an error
  assert.strictEqual((await C.runCheck('text', { text: 'x', mode: 'absent' }, base + '/nothing', f)).result, 'fail');
  assert.strictEqual((await C.runCheck('links', { areas: ['page'] }, base + '/down', f)).result, 'error');
  assert.strictEqual((await C.runCheck('links', { areas: ['page'] }, 'http://127.0.0.1:1/', f)).result, 'error');

  // issue = all its pages: any fail -> fail; else any error -> error; else pass
  r = await C.runIssue({ check_type: 'links', check_config: { areas: ['header', 'footer'] }, pages: [base + '/good', base + '/bad'] }, f);
  assert.strictEqual(r.result, 'fail'); assert.ok(r.detail.includes(base + '/bad'));
  r = await C.runIssue({ check_type: 'response', check_config: { expect: '200' }, pages: [base + '/a', base + '/down'] }, f);
  assert.strictEqual(r.result, 'error');
  assert.strictEqual((await C.runIssue({ check_type: 'links', check_config: { areas: ['page'] }, pages: [] }, f)).result, 'error', 'no pages is an error');

  // retry: only failures are rerun, after one wait; the second result is final
  let waits = 0; const calls = {};
  const results = await C.withRetry([{ id: 1 }, { id: 2 }, { id: 3 }], async it => {
    calls[it.id] = (calls[it.id] || 0) + 1;
    if (it.id === 1) return { result: 'pass' };
    if (it.id === 2) return { result: calls[2] === 1 ? 'fail' : 'pass' };   // flaky, recovers
    return { result: 'fail' };                                               // really broken
  }, async () => { waits++; });
  assert.deepStrictEqual(results.map(x => x.outcome.result), ['pass', 'pass', 'fail']);
  assert.deepStrictEqual(calls, { 1: 1, 2: 2, 3: 2 }); assert.strictEqual(waits, 1);
  waits = 0; await C.withRetry([{ id: 1 }], async () => ({ result: 'pass' }), async () => { waits++; });
  assert.strictEqual(waits, 0, 'no wait when nothing failed');

  // automatic audit checks: 'fail' means the audit problem is still there
  for (const p of ['/sitemap.xml', '/wp-sitemap.xml', '/wp-sitemap-posts-1.xml']) pages[p] = pages[p].replaceAll('BASE', base);
  const row = (cols, check_type = 'manual') => ({ check_type, pages: [], audit: { columns: Object.entries(cols) } });
  const audit = async (problem, path, ev = '') => (await C.runIssue(row({ 'URL or location': base + path, Problem: problem, 'Current value / evidence': ev }), f)).result;
  assert.strictEqual(C.autoProblem(row({ 'URL or location': base + '/', Problem: 'Duplicate H1' })), 'Duplicate H1');
  assert.strictEqual(C.autoProblem(row({ 'URL or location': base + '/', Problem: 'Page-level claims need a source; Duplicate H1' })), null, 'any part needing a person keeps it by hand');
  assert.strictEqual(C.autoProblem(row({ 'URL or location': 'Site-wide header and footer', Problem: 'Duplicate H1' })), null, 'needs a real address');
  assert.strictEqual(C.autoProblem(row({ 'URL or location': base + '/', Problem: 'Duplicate H1' }, 'links')), 'Duplicate H1');
  assert.strictEqual(await audit('Duplicate H1', '/two-h1'), 'fail');
  assert.strictEqual(await audit('Duplicate H1', '/one-h1'), 'pass');
  assert.strictEqual(await audit('Title shared with other pages', '/two-h1', 'Same title as /one-h1'), 'fail');
  assert.strictEqual(await audit('Title shared with other pages', '/good', 'Same title as /one-h1'), 'pass');
  assert.strictEqual(await audit('Title under 30 characters', '/good'), 'fail');
  assert.strictEqual(await audit('Canonical URL padded with spaces', '/one-h1'), 'fail');
  assert.strictEqual(await audit('No canonical tag', '/one-h1'), 'pass');
  assert.strictEqual(await audit('Duplicate head tags from the state page template', '/one-h1'), 'pass', 'svg <title> in the body does not count');
  assert.strictEqual(await audit('Images without dimensions', '/two-h1'), 'fail');
  assert.strictEqual(await audit('Image over 250 KB', '/big.png', 'used on 1 page(s): /two-h1'), 'fail');
  assert.strictEqual(await audit('Image over 250 KB', '/big.png', 'used on 1 page(s): /one-h1'), 'pass', 'big file no longer used');
  assert.strictEqual(await audit('Image over 250 KB', '/small.png'), 'pass');
  assert.strictEqual(await audit('Broken image or file', '/assets/missing.png', 'Returns 404. Used on 1 page(s): /uses-missing'), 'fail');
  assert.strictEqual(await audit('Broken image or file', '/assets/missing.png', 'Returns 404. Used on 1 page(s): /good'), 'pass');
  assert.strictEqual(await audit('Sitemap lists a URL that redirects', '/moved'), 'fail');
  assert.strictEqual(await audit('Sitemap lists a URL that redirects; Listed twice in the sitemap', '/a'), 'fail', 'second part still broken');
  assert.strictEqual(await audit('Linked live page missing from the sitemap', '/b'), 'fail');
  assert.strictEqual(await audit('Internal link points to a URL that redirects (on the homepage)', '/moved', 'Linked from 1 page(s): /'), 'fail');
  assert.strictEqual(await audit('Internal link points to a URL that redirects', '/moved', 'Linked from: /one-h1'), 'pass');
  const o8 = async url => (await C.runIssue(row({ 'Link URL': base + url, 'Change or keep': 'Change <h4> to <span class="menu-title">' }), f)).result;
  assert.strictEqual(await o8('/a'), 'fail'); assert.strictEqual(await o8('/b'), 'pass');

  // leaphealth.ai audit wording (Nov 2026)
  const robotsRows = ['robots.txt blocks Bingbot from the whole site', 'robots.txt has no Sitemap line', '/email-signatures/ is only blocked for Bingbot', 'No AI search crawler is named'];
  for (const p of robotsRows) assert.strictEqual(await audit(p, '/robots.txt'), 'fail', p);
  pages['/robots.txt'] = `User-agent: *\nUser-agent: GPTBot\nDisallow: /email-signatures/\n\nUser-agent: bingbot\nDisallow: /email-signatures/\n\nSitemap: ${base}/wp-sitemap.xml\n`;
  for (const p of robotsRows) assert.strictEqual(await audit(p, '/robots.txt'), 'pass', p + ' (GPTBot shares the * group)');
  assert.strictEqual(await audit('No llms.txt file', '/llms.txt'), 'fail');
  pages['/llms.txt'] = '<html><body>Not found</body></html>';
  assert.strictEqual(await audit('No llms.txt file', '/llms.txt'), 'fail', 'an HTML page is not llms.txt');
  pages['/llms.txt'] = '# Leap Health\n- /providers/';
  assert.strictEqual(await audit('No llms.txt file', '/llms.txt'), 'pass');
  assert.strictEqual(await audit('Author ID query returns a server error', '/author-500'), 'fail');
  assert.strictEqual(await audit('Author ID query returns a server error', '/gone'), 'pass');
  assert.strictEqual(await audit('Canonical points to a different page', '/canon-other'), 'fail');
  assert.strictEqual(await audit('Canonical points to a different page', '/dup-head'), 'fail', 'two canonicals');
  assert.strictEqual(await audit('Canonical points to a different page', '/two-h1'), 'fail', 'no canonical');
  assert.strictEqual(await audit('Canonical points to the old URL, which redirects back to this page', '/canon-self'), 'pass', 'own address, trailing slash tolerant');
  assert.strictEqual(await audit('Canonical points to the old URL, which redirects back to this page', '/moved'), 'pass', 'page now redirects');
  for (const p of ['Two title tags', 'Canonical declared twice', 'Robots meta repeated']) {
    assert.strictEqual(await audit(p, '/dup-head'), 'fail', p); assert.strictEqual(await audit(p, '/one-h1'), 'pass', p);
  }
  assert.strictEqual(await audit('More than one H1', '/two-h1'), 'fail');
  assert.strictEqual(await audit('No H1', '/good'), 'fail'); assert.strictEqual(await audit('No H1', '/one-h1'), 'pass');
  assert.strictEqual(await audit('Dated year in title or H1', '/dated'), 'fail');
  assert.strictEqual(await audit('Dated year in title or H1', '/this-year'), 'pass', 'the current year is fine');
  assert.strictEqual(await audit('Banned word in title, H1 or description', '/dated'), 'fail');
  assert.strictEqual(await audit('Banned word in title, H1 or description', '/good'), 'pass');
  assert.strictEqual(await audit('Banned words in the body copy', '/dated'), 'fail');
  assert.strictEqual(await audit('Banned words in the body copy', '/this-year'), 'pass');
  assert.strictEqual(await audit('Banned word in title, H1 or description', '/h2-only'), 'fail', 'H2 counts, as in the audit');
  assert.strictEqual(await audit('Banned word in title, H1 or description', '/head-only'), 'fail', 'a second title or the only title counts');
  assert.strictEqual(await audit('No meta description', '/two-h1'), 'fail'); assert.strictEqual(await audit('No meta description', '/good'), 'pass');
  assert.strictEqual(await audit('Description under 70 characters', '/good'), 'fail');
  assert.strictEqual(await audit('Description shared with other pages', '/same-desc', 'Same as /good'), 'fail', '"Same as /x"');
  assert.strictEqual(await audit('Same title as another live page', '/two-h1', 'Title "same title here" also on /one-h1'), 'fail', '"also on /x"');
  assert.strictEqual(await audit('Same title as another live page', '/good', 'Title "good page" also on /one-h1'), 'pass');
  assert.strictEqual(await audit('Blog post has no Article schema', '/schema'), 'pass');
  assert.strictEqual(await audit('Blog post has no Article schema', '/good'), 'fail');
  assert.strictEqual(await audit('Home page has no Organization or SoftwareApplication schema', '/schema'), 'pass', 'MedicalOrganization in @graph counts');
  assert.strictEqual(await audit('Empty heading tags', '/schema'), 'fail'); assert.strictEqual(await audit('Empty heading tags', '/one-h1'), 'pass');
  assert.strictEqual(await audit('Images without alt text', '/two-h1'), 'fail'); assert.strictEqual(await audit('Images without alt text', '/schema'), 'pass', 'alt="" is fine');
  assert.strictEqual(await audit('No lazy loading', '/two-h1'), 'fail'); assert.strictEqual(await audit('No lazy loading', '/schema'), 'pass');
  assert.strictEqual(await audit('Internal link is broken', '/assets/missing.png', 'Final status 404. On 1 page(s): /uses-missing'), 'fail');
  assert.strictEqual(await audit('Internal link is broken', '/assets/missing.png', 'Final status 404. On 1 page(s): /good'), 'pass', '"On N page(s):" names the pages');
  assert.strictEqual(await audit('Internal link points to a URL that redirects', '/moved', 'Linked from 7 page(s): /one-h1, / and 5 more'), 'fail', '"and 5 more" is not part of the last page');
  assert.strictEqual(await audit('Media file over 250 KB', '/big.png', '300 KB; used on 1 page(s): /two-h1'), 'fail');
  assert.strictEqual(await audit('Image file over 250 KB', '/big.png', '300 KB; used on 1 page(s): /uses-in-css'), 'fail', 'a background image in the page stylesheet still counts');
  const sizeRow = (url, site) => ({ ...row({ 'URL or location': url, Problem: 'Image file over 250 KB' }), site });
  assert.strictEqual(C.autoProblem(sizeRow('https://cdn.vidyard.com/x.gif', 'Leap Health')), null, 'large file on a CDN: by hand');
  assert.strictEqual(C.autoProblem(sizeRow('https://leaphealth.ai/wp-content/uploads/x.png', 'Leap Health')), 'Image file over 250 KB');
  assert.strictEqual(await audit('Listed in both sitemaps', '/a'), 'fail'); assert.strictEqual(await audit('Listed in both sitemaps', '/moved'), 'pass');
  assert.strictEqual(await audit('Sitemap lists a noindex page', '/noindex-page'), 'fail');
  assert.strictEqual(await audit('Sitemap lists a noindex page', '/a'), 'pass', 'listed but indexable');
  assert.strictEqual(await audit('Sitemap lists a noindex page', '/b'), 'pass', 'not listed');
  assert.strictEqual(await audit('Sitemap lists a draft, test, thank you or attachment page', '/draft'), 'fail');
  assert.strictEqual(await audit('Indexable page missing from the sitemap', '/draft'), 'pass', 'a child of the WordPress sitemap index counts');
  assert.strictEqual(await audit('Indexable page missing from the sitemap', '/canon-other'), 'pass', 'its canonical /a is listed');
  assert.strictEqual(await audit('Indexable page missing from the sitemap', '/canon-self'), 'fail', 'canonical /canon-self/ is not listed either');
  assert.strictEqual(await audit('Indexable page missing from the sitemap', '/b'), 'fail', 'no canonical, not listed');
  assert.strictEqual(await audit('Indexable page missing from the sitemap', '/c/2/'), 'pass', 'page 2 of a list is not expected in a sitemap');
  assert.strictEqual(await audit('Indexable page missing from the sitemap', '/doctors-1/'), 'fail', 'a name ending in a number is not a list page');
  const staticMap = 'Static sitemap file is out of date and competes with the WordPress sitemap';
  assert.strictEqual(await audit(staticMap, '/sitemap.xml'), 'fail'); assert.strictEqual(await audit(staticMap, '/moved'), 'pass');
  const draft = p => audit('Draft, test, thank you or attachment page is public and indexable', p);
  assert.strictEqual(await draft('/draft'), 'fail');
  assert.strictEqual(await draft('/noindex-page'), 'fail', 'noindex but still in the sitemap');
  assert.strictEqual(await draft('/noindex-unlisted'), 'pass');
  assert.strictEqual(await draft('/gone'), 'pass'); assert.strictEqual(await draft('/moved'), 'pass');
  assert.strictEqual(C.autoProblem(row({ 'URL or location': 'https://leaphealth.ai/x/', Problem: 'No H1; Title over 65 characters; Banned word in title, H1 or description' })),
    'No H1; Title over 65 characters; Banned word in title, H1 or description');
  // A file on a CDN or the other site is looked for on the issue's own site; own subdomains stay as they are.
  assert.strictEqual(C.originFor('https://cdn.vidyard.com/x.gif', 'Leap Health'), 'https://leaphealth.ai');
  assert.strictEqual(C.originFor('https://www.curemd.com/x.mp4', 'Leap Health'), 'https://leaphealth.ai');
  assert.strictEqual(C.originFor('https://blog.curemd.com/a.png', 'CureMD'), 'https://blog.curemd.com');
  assert.strictEqual(C.originFor(base + '/x', undefined), base);

  server.close();
  console.log('all checks passed');
})().catch(e => { console.error(e); process.exit(1); });
