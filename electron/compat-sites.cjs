'use strict'

/**
 * Compatibility mode for the Windows app: which sites open in a Chromium view instead of Nova's engine, and which
 * requests that view blocks. A copy of the Android app's rules (android/.../CompatSites.kt, AdHosts.kt); generated from
 * them, keep the lists in step when those change.
 */

/** Sites that need a full JavaScript engine to work at all (Google's signed-in apps, script-built sites). */
const DEFAULT_HOSTS = ["gmail.com", "mail.google.com", "accounts.google.com", "myaccount.google.com", "docs.google.com", "drive.google.com", "calendar.google.com", "meet.google.com", "keep.google.com", "photos.google.com", "contacts.google.com", "chat.google.com", "youtube.com", "reddit.com", "facebook.com", "instagram.com", "amazon.in", "amazon.com", "linkedin.com", "x.com", "twitter.com"]

/** Hosts a compatibility page moves between without going back to Nova's engine (Google's sign-in hops). */
const STAY_SUFFIXES = ["google.com", "gmail.com", "googleusercontent.com", "gstatic.com", "youtube.com", "googleapis.com"]

const AD_HOSTS = ["doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com", "googletagservices.com", "pagead2.googlesyndication.com", "imasdk.googleapis.com", "amazon-adsystem.com", "adnxs.com", "criteo.com", "criteo.net", "taboola.com", "outbrain.com", "pubmatic.com", "rubiconproject.com", "openx.net", "casalemedia.com", "indexww.com", "smartadserver.com", "adsrvr.org", "media.net", "sharethrough.com", "33across.com", "yieldmo.com", "teads.tv", "adform.net", "ads-twitter.com", "ads.linkedin.com", "advertising.com", "adroll.com", "zedo.com", "ads.reddit.com", "alb.reddit.com", "redditstatic.com/ads", "googletagmanager.com/gtag/js?id=AW-", "2mdn.net", "adcolony.com", "applovin.com", "unityads.unity3d.com", "inmobi.com", "mopub.com", "vungle.com", "chartboost.com", "ironsrc.com", "bidswitch.net", "contextweb.com", "lijit.com", "sovrn.com", "gumgum.com", "triplelift.com", "spotxchange.com", "springserve.com", "adskeeper.co.uk", "mgid.com", "revcontent.com", "propellerads.com", "popads.net", "popcash.net", "exoclick.com", "adsterra.com", "hilltopads.net", "trafficjunky.net", "juicyads.com", "yandex.ru/ads", "an.yandex.ru", "ads.yahoo.com", "gemini.yahoo.com", "ads.pubmatic.com", "c.amazon-adsystem.com", "aax.amazon-adsystem.com", "ads.tiktok.com", "youtube.com/pagead", "youtube.com/api/stats/ads", "youtube.com/get_midroll_info", "google.com/aclk", "bing.com/aclk", "duckduckgo.com/y.js", "adfox.yandex.ru", "offerwall.yandex.net", "ads-api.tiktok.com", "ads-sg.tiktok.com", "business-api.tiktok.com", "ads-api.twitter.com", "ads.pinterest.com", "ads.youtube.com", "an.facebook.com", "adtech.yahooinc.com", "partnerads.ysm.yahoo.com", "api-adservices.apple.com", "iadsdk.apple.com", "samsungads.com", "ads.oppomobile.com", "adsfs.oppomobile.com", "api.ad.xiaomi.com", "sdkconfig.ad.xiaomi.com", "sdkconfig.ad.intl.xiaomi.com", "bdapi-ads.realmemobile.com", "bdapi-in-ads.realmemobile.com", "adtago.s3.amazonaws.com", "advice-ads.s3.amazonaws.com"]

const TRACKER_HOSTS = ["google-analytics.com", "analytics.google.com", "cloudflareinsights.com", "googletagmanager.com", "stats.g.doubleclick.net", "scorecardresearch.com", "quantserve.com", "moatads.com", "doubleverify.com", "adsafeprotected.com", "chartbeat.com", "chartbeat.net", "parsely.com", "comscore.com", "omtrdc.net", "demdex.net", "krxd.net", "bluekai.com", "hotjar.com", "hotjar.io", "clarity.ms", "fullstory.com", "mouseflow.com", "crazyegg.com", "segment.io", "cdn.segment.com", "api.segment.io", "mixpanel.com", "amplitude.com", "heap.io", "heapanalytics.com", "nr-data.net", "newrelic.com/nr-", "bat.bing.com", "connect.facebook.net", "facebook.com/tr?", "facebook.com/tr/", "analytics.tiktok.com", "analytics.twitter.com", "static.ads-twitter.com", "px.ads.linkedin.com", "snap.licdn.com", "appsflyer.com", "adjust.com", "kochava.com", "branch.io/v1/", "mc.yandex.ru", "yandex.ru/metrika", "youtube.com/ptracking", "youtube.com/api/stats/atr", "reddit.com/static/pixel", "events.redditmedia.com", "pixel.reddit.com", "bugsnag.com", "app.getsentry.com", "browser.sentry-cdn.com", "luckyorange.com", "luckyorange.net", "freshmarketer.com", "adfstat.yandex.ru", "appmetrica.yandex.ru", "metrika.yandex.ru", "extmaps-api.yandex.net", "analytics-sg.tiktok.com", "log.byteoversea.com", "analytics.pointdrive.linkedin.com", "events.reddit.com", "analytics.yahoo.com", "analytics.query.yahoo.com", "geo.yahoo.com", "log.fc.yahoo.com", "udcm.yahoo.com", "log.pinterest.com", "trk.pinterest.com", "pixel.facebook.com", "stats.wp.com", "click.googleanalytics.com", "analytics.s3.amazonaws.com", "analyticsengine.s3.amazonaws.com", "2o7.net", "books-analytics-events.apple.com", "notes-analytics-events.apple.com", "weather-analytics-events.apple.com", "metrics.icloud.com", "metrics.mzstatic.com", "nmetrics.samsung.com", "smetrics.samsung.com", "analytics-api.samsunghealthcn.com", "data.mistat.xiaomi.com", "data.mistat.india.xiaomi.com", "data.mistat.rus.xiaomi.com", "tracking.rus.miui.com", "click.oneplus.cn", "iot-logser.realme.com", "iot-eu-logser.realme.com", "grs.hicloud.com", "logbak.hicloud.com", "logservice.hicloud.com", "logservice1.hicloud.com", "metrics.data.hicloud.com", "metrics2.data.hicloud.com"]

/** The lower-case host of an http(s) URL without a leading "www.", or null. */
function hostOf(url) {
  let u
  try { u = new URL(String(url).trim()) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  return u.hostname.toLowerCase().replace(/^www./, '') || null
}

const matches = (host, site) => host === site || host.endsWith('.' + site)

/** Google's results pages (google.com/search, google.co.in/search…): script-built, the engine shows nothing. */
function isGoogleSearch(host, url) {
  if (!(host.startsWith('google.') || host.includes('.google.'))) return false
  try { return new URL(url).pathname === '/search' } catch { return false }
}

/** True when `url` opens in compatibility mode: a default site or one switched on, and not one switched off. */
function needsCompat(url, on = [], off = []) {
  const host = hostOf(url)
  if (!host) return false
  if (off.some((s) => matches(host, s))) return false
  return DEFAULT_HOSTS.some((s) => matches(host, s)) || on.some((s) => matches(host, s)) || isGoogleSearch(host, url)
}

/** True when a navigation inside a compatibility page to `url` stays there; other links go back to Nova's engine. */
function staysInCompat(url, isRedirect, on = [], off = []) {
  if (isRedirect) return true
  const host = hostOf(url)
  if (!host) return true // non-http(s) schemes: left to the view
  if (needsCompat(url, on, off)) return true
  if (off.some((s) => matches(host, s))) return false
  return STAY_SUFFIXES.some((s) => matches(host, s))
}

function matchesAny(list, host, hostAndPath) {
  return list.some((site) => (site.includes('/') ? hostAndPath.startsWith(site) || hostAndPath.includes('.' + site) : matches(host, site)))
}

/** 'ad', 'tracker' or null for a request URL (Android's AdHosts.classify). */
function classify(url) {
  let u
  try { u = new URL(url) } catch { return null }
  const host = u.hostname.toLowerCase()
  if (!host) return null
  const hostAndPath = host + u.pathname + u.search
  if (u.pathname.endsWith('/ads.js') || u.pathname.endsWith('/pagead.js')) return 'ad'
  if (matchesAny(AD_HOSTS, host, hostAndPath)) return 'ad'
  if (matchesAny(TRACKER_HOSTS, host, hostAndPath)) return 'tracker'
  return null
}

module.exports = { DEFAULT_HOSTS, hostOf, needsCompat, staysInCompat, classify }
