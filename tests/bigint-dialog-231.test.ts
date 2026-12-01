/**
 * Google's xjs failed with "BigInt is not a function"; MDN's module bundle threw on
 * `"closedBy" in HTMLDialogElement.prototype`. `10n` also parsed as an object and BigInt arithmetic used Numbers.
 */
import { describe, expect, it } from 'vitest';
import { runJS, createGlobalEnv } from '../src/browser/js/index';
import { EventLoop } from '../src/browser/js/event-loop';
import { DomTree } from '../src/browser/rendering/dom-tree';
import { HtmlParser } from '../src/browser/rendering/html-parser';

function page() {
  const domTree = new DomTree();
  const doc = domTree.buildFromHtml((new HtmlParser().parse('<html><head></head><body><dialog id="d">hi</dialog></body></html>') as unknown as { document: never }).document);
  const loop = new EventLoop();
  const env = createGlobalEnv(doc as never, domTree as never, loop);
  return (src: string): string => {
    const r = runJS(src, { document: doc, domTree, globalEnv: env, eventLoop: loop } as never);
    if (r.error) return 'ERR ' + r.error.message;
    return String((r.value as { value?: unknown })?.value ?? r.value);
  };
}

describe('BigInt', () => {
  it('literals, arithmetic and conversions keep BigInt semantics', () => {
    const run = page();
    expect(run('[typeof 10n, typeof (10n * 3n), 10n * 3n, 7n / 2n, -7n % 2n, 2n ** 64n, 0xFFn, -5n, ~0n, 1n << 40n, 255n >> 4n, 6n & 3n].join()'))
      .toBe('bigint,bigint,30,3,-1,18446744073709551616,255,-5,-1,1099511627776,15,2');
    expect(run('var a = 1n; a += 2n; a++; var o = { b: 5n }; o.b--; [a, typeof a, o.b, String(9007199254740993n), (255n).toString(16), 1n + "x", 5n > 3, 2n == 2, 2n === 2].join()'))
      .toBe('4,bigint,4,9007199254740993,ff,1x,true,true,false');
    expect(run('[BigInt(5), BigInt("0x10"), BigInt(true), typeof BigInt(1), BigInt.asUintN(8, 257n), BigInt.asIntN(8, 255n)].join()')).toBe('5,16,1,bigint,1,-1');
  });

  it('throws where browsers do', () => {
    const run = page();
    expect(run('var r = "no"; try { 1n + 1; } catch (e) { r = e instanceof TypeError; } r')).toBe('true');
    expect(run('var r = "no"; try { 1n / 0n; } catch (e) { r = e instanceof RangeError; } r')).toBe('true');
    expect(run('var r = "no"; try { BigInt(1.5); } catch (e) { r = e instanceof RangeError; } r')).toBe('true');
  });
});

describe('HTMLDialogElement', () => {
  it('exists, is the dialog\'s interface, and opens and closes', () => {
    const run = page();
    expect(run('["closedBy" in HTMLDialogElement.prototype, document.getElementById("d") instanceof HTMLDialogElement, document.getElementById("d") instanceof HTMLElement].join()')).toBe('false,true,true');
    expect(run(`var d = document.getElementById("d"), log = [];
      d.addEventListener("close", function () { log.push("close:" + d.returnValue); });
      d.showModal(); log.push(d.open, d.hasAttribute("open"));
      d.close("ok"); log.push(d.open);
      d.close("again");
      d.show(); d.open = false; log.push(d.open);
      log.join()`)).toBe('true,true,close:ok,false,false');
  });
});

describe('AbortSignal', () => {
  it('abort, any and timeout exist and follow their sources (Google xjs: "reading \'any\'")', () => {
    const run = page();
    expect(run(`var c1 = new AbortController(), c2 = new AbortController();
      var both = AbortSignal.any([c1.signal, c2.signal]), log = [];
      both.addEventListener("abort", function () { log.push("abort:" + both.reason); });
      log.push(both.aborted); c2.abort("why"); log.push(both.aborted);
      var pre = AbortSignal.abort("r");
      log.push(pre.aborted, pre.reason, AbortSignal.any([pre]).aborted, AbortSignal.timeout(1000).aborted, typeof AbortSignal);
      var r = "no"; try { new AbortSignal(); } catch (e) { r = e instanceof TypeError; } log.push(r);
      log.join()`)).toBe('false,abort:why,true,true,r,true,false,function,true');
  });
});
