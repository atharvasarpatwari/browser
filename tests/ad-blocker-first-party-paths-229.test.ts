/**
 * Sweep #9: microsoft.com's own component scripts (/clientlib-web-components/banner/…) matched the generic
 * `/banner/` rule, failed as "Failed to fetch external script", and the page threw 13 errors after them.
 * Generic path rules now skip the page's own site; host rules and the ads.js file-name rule do not.
 */
import { expect, it } from 'vitest';
import { AdBlocker, installNetworkAdBlocking } from '../src/browser/security/ad-blocker';

const banner = 'https://www.microsoft.com/echo/etc.clientlibs/store/clientlibs/clientlib-web-components/banner/banner-heading/v1.min.js';

it('generic path rules spare the page\'s own site', () => {
  const b = new AdBlocker();
  expect(b.shouldBlock(banner, undefined, 'https://www.microsoft.com/en-us/').blocked).toBe(false);
  expect(b.shouldBlock('https://news.bbc.co.uk/ads/x.js', undefined, 'https://www.bbc.co.uk/').blocked).toBe(false);
  expect(b.shouldBlock(banner, undefined, 'https://example.org/').blocked).toBe(true); // third party
  expect(b.shouldBlock(banner).blocked).toBe(true); // no page known
  expect(b.shouldBlock('https://example.co.uk/ads/x.js', undefined, 'https://other.co.uk/').blocked).toBe(true); // co.uk is not one site
  expect(b.shouldBlock('https://adblock.turtlecute.org/js/widget/ads.js', undefined, 'https://adblock.turtlecute.org/').blocked).toBe(true);
  expect(b.shouldBlock('https://doubleclick.net/banner/x', undefined, 'https://doubleclick.net/').blocked).toBe(true); // host rule
});

it('the network wrapper passes the page on screen', async () => {
  const target = { fetch: (async () => new Response('ok')) as typeof fetch };
  let page = 'https://www.microsoft.com/en-us/';
  installNetworkAdBlocking(new AdBlocker(), undefined, target, { pageUrl: () => page });
  await expect(target.fetch(banner)).resolves.toBeInstanceOf(Response);
  page = 'https://example.org/';
  await expect(target.fetch(banner)).rejects.toThrow(/ad blocker/);
});
