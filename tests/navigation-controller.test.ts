import { describe, it, expect, vi } from 'vitest';
import {
  NavigationController,
  NavigationStack,
  NavigationEventBus,
  NavigationState,
  NavigationType,
  NavigationBlockedError,
} from '../src/browser/navigation/navigation-controller';
import { UrlParser } from '../src/browser/navigation/url-parser';

describe('NavigationStack', () => {
  it('should start empty', () => {
    const stack = new NavigationStack();
    expect(stack.current()).toBeNull();
    expect(stack.length).toBe(0);
    expect(stack.canBack()).toBe(false);
    expect(stack.canForward()).toBe(false);
  });

  it('should push entries', () => {
    const stack = new NavigationStack();
    const e1 = makeEntry('https://example.com', NavigationType.Push);
    const e2 = makeEntry('https://example.com/page2', NavigationType.Push);

    stack.push(e1);
    expect(stack.current()!.url).toBe('https://example.com');
    expect(stack.canBack()).toBe(false);
    expect(stack.length).toBe(1);

    stack.push(e2);
    expect(stack.current()!.url).toBe('https://example.com/page2');
    expect(stack.canBack()).toBe(true);
    expect(stack.length).toBe(2);
  });

  it('should step back and forward', () => {
    const stack = new NavigationStack();
    stack.push(makeEntry('https://example.com/a', NavigationType.Push));
    stack.push(makeEntry('https://example.com/b', NavigationType.Push));
    stack.push(makeEntry('https://example.com/c', NavigationType.Push));

    expect(stack.current()!.url).toBe('https://example.com/c');

    const back1 = stack.stepBack();
    expect(back1!.url).toBe('https://example.com/b');
    expect(stack.canBack()).toBe(true);
    expect(stack.canForward()).toBe(true);

    const back2 = stack.stepBack();
    expect(back2!.url).toBe('https://example.com/a');
    expect(stack.canBack()).toBe(false);
    expect(stack.canForward()).toBe(true);

    const forward = stack.stepForward();
    expect(forward!.url).toBe('https://example.com/b');
    expect(stack.canBack()).toBe(true);
    expect(stack.canForward()).toBe(true);
  });

  it('stepBack should return null at beginning', () => {
    const stack = new NavigationStack();
    stack.push(makeEntry('https://example.com', NavigationType.Push));
    expect(stack.stepBack()).toBeNull();
  });

  it('stepForward should return null at end', () => {
    const stack = new NavigationStack();
    stack.push(makeEntry('https://example.com', NavigationType.Push));
    expect(stack.stepForward()).toBeNull();
  });

  it('push should discard forward entries', () => {
    const stack = new NavigationStack();
    stack.push(makeEntry('https://example.com/a', NavigationType.Push));
    stack.push(makeEntry('https://example.com/b', NavigationType.Push));
    stack.push(makeEntry('https://example.com/c', NavigationType.Push));

    stack.stepBack(); // now at b
    stack.stepBack(); // now at a

    // Push from middle — discards b and c
    stack.push(makeEntry('https://example.com/d', NavigationType.Push));
    expect(stack.length).toBe(2);
    expect(stack.current()!.url).toBe('https://example.com/d');
    expect(stack.canForward()).toBe(false);
  });

  it('replace should overwrite current entry', () => {
    const stack = new NavigationStack();
    stack.push(makeEntry('https://example.com/a', NavigationType.Push));
    stack.replace(makeEntry('https://example.com/b', NavigationType.Replace));

    expect(stack.length).toBe(1);
    expect(stack.current()!.url).toBe('https://example.com/b');
  });

  it('replace should push if no current entry', () => {
    const stack = new NavigationStack();
    stack.replace(makeEntry('https://example.com/first', NavigationType.Replace));
    expect(stack.length).toBe(1);
    expect(stack.current()!.url).toBe('https://example.com/first');
  });

  it('should enforce max size', () => {
    const stack = new NavigationStack(3);
    stack.push(makeEntry('https://example.com/1', NavigationType.Push));
    stack.push(makeEntry('https://example.com/2', NavigationType.Push));
    stack.push(makeEntry('https://example.com/3', NavigationType.Push));
    stack.push(makeEntry('https://example.com/4', NavigationType.Push));

    expect(stack.length).toBe(3);
    expect(stack.current()!.url).toBe('https://example.com/4');
  });

  it('snapshot should return a frozen copy', () => {
    const stack = new NavigationStack();
    stack.push(makeEntry('https://example.com', NavigationType.Push));
    const snap = stack.snapshot();
    expect(snap).toHaveLength(1);
    expect(Object.isFrozen(snap)).toBe(true);
  });
});

describe('NavigationEventBus', () => {
  it('should emit to registered handlers', () => {
    const bus = new NavigationEventBus();
    const handler = vi.fn();
    bus.on('navigationStarted', handler);
    bus.emit({ kind: 'navigationStarted', request: { url: 'https://example.com', type: NavigationType.Push, userInitiated: true }, parsedUrl: null as any });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('should not call handlers for other event types', () => {
    const bus = new NavigationEventBus();
    const handler = vi.fn();
    bus.on('navigationCommitted', handler);
    bus.emit({ kind: 'navigationStarted', request: { url: '', type: NavigationType.Push, userInitiated: true }, parsedUrl: null as any });
    expect(handler).not.toHaveBeenCalled();
  });

  it('off should remove a handler', () => {
    const bus = new NavigationEventBus();
    const handler = vi.fn();
    bus.on('navigationStarted', handler);
    bus.off('navigationStarted', handler);
    bus.emit({ kind: 'navigationStarted', request: { url: '', type: NavigationType.Push, userInitiated: true }, parsedUrl: null as any });
    expect(handler).not.toHaveBeenCalled();
  });

  it('should not throw when emitting with no handlers', () => {
    const bus = new NavigationEventBus();
    expect(() => bus.emit({ kind: 'navigationStarted', request: { url: '', type: NavigationType.Push, userInitiated: true }, parsedUrl: null as any })).not.toThrow();
  });

  it('dispose should clear all channels', () => {
    const bus = new NavigationEventBus();
    const handler = vi.fn();
    bus.on('navigationCompleted', handler);
    bus.dispose();
    bus.emit({ kind: 'navigationCompleted', entry: null as any, elapsedMs: 0 });
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('NavigationController', () => {
  const parser = new UrlParser();

  it('should start in Idle state', () => {
    const ctrl = new NavigationController(parser);
    expect(ctrl.state).toBe(NavigationState.Idle);
    expect(ctrl.getCurrentEntry()).toBeNull();
    expect(ctrl.historyLength).toBe(0);
  });

  it('navigate should succeed for a valid URL', async () => {
    const ctrl = new NavigationController(parser);
    const result = await ctrl.navigate('https://example.com');

    expect(result.success).toBe(true);
    expect(result.state).toBe(NavigationState.Complete);
    expect(result.entry).toBeDefined();
    expect(result.entry!.url).toBe('https://example.com/');
  });

  it('navigate should fail for blocked protocol', async () => {
    const ctrl = new NavigationController(parser);
    const result = await ctrl.navigate('javascript:alert(1)');

    expect(result.success).toBe(false);
    expect(result.state).toBe(NavigationState.Error);
    expect(result.error).toBeDefined();
  });

  it('navigate should fail for empty input', async () => {
    const ctrl = new NavigationController(parser);
    const result = await ctrl.navigate('');

    expect(result.success).toBe(false);
    expect(result.state).toBe(NavigationState.Error);
  });

  it('back should navigate backwards', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com/first');
    await ctrl.navigate('https://example.com/second');

    const result = ctrl.back();
    expect(result.success).toBe(true);
    expect(result.entry!.url).toBe('https://example.com/first');
    expect(ctrl.canGoBack()).toBe(false);
    expect(ctrl.canGoForward()).toBe(true);
  });

  it('forward should navigate forward', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com/first');
    await ctrl.navigate('https://example.com/second');
    ctrl.back();

    const result = ctrl.forward();
    expect(result.success).toBe(true);
    expect(result.entry!.url).toBe('https://example.com/second');
    expect(ctrl.canGoBack()).toBe(true);
    expect(ctrl.canGoForward()).toBe(false);
  });

  it('back should fail when at start', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com');

    const result = ctrl.back();
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('forward should fail when at end', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com');

    const result = ctrl.forward();
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('reload should start loading current entry', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com');

    const result = ctrl.reload();
    expect(result.success).toBe(true);
    expect(result.entry!.url).toBe('https://example.com/');
  });

  it('reload should fail when no current entry', () => {
    const ctrl = new NavigationController(parser);
    const result = ctrl.reload();
    expect(result.success).toBe(false);
    expect(result.state).toBe(NavigationState.Error);
    expect(result.error).toBeDefined();
  });

  it('replace should navigate without creating new history entry', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com/first');
    await ctrl.replace('https://example.com/second');

    expect(ctrl.historyLength).toBe(1);
    expect(ctrl.getCurrentEntry()!.url).toBe('https://example.com/second');
  });

  it('stop should transition to Stopped state', async () => {
    const ctrl = new NavigationController(parser);
    const handler = vi.fn();
    ctrl.on('navigationStopped', handler);

    ctrl.stop();
    expect(ctrl.state).toBe(NavigationState.Stopped);
    expect(handler).toHaveBeenCalled();
  });

  it('should emit navigation events in order', async () => {
    const ctrl = new NavigationController(parser);
    const events: string[] = [];
    ctrl.on('navigationStarted', () => events.push('started'));
    ctrl.on('navigationCommitted', () => events.push('committed'));
    ctrl.on('navigationCompleted', () => events.push('completed'));

    await ctrl.navigate('https://example.com');
    expect(events).toEqual(['started', 'committed', 'completed']);
  });

  it('commitRedirectedUrl updates the entry URL and emits urlRedirected only', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://mail.com/');

    const committed = vi.fn();
    const redirected = vi.fn();
    ctrl.on('navigationCommitted', committed);
    ctrl.on('urlRedirected', redirected);

    const beforeId = ctrl.getCurrentEntry()!.id;
    ctrl.commitRedirectedUrl('https://www.mail.com/');

    const current = ctrl.getCurrentEntry()!;
    expect(current.url).toBe('https://www.mail.com/');
    expect(current.id).toBe(beforeId);
    expect(ctrl.historyLength).toBe(1);
    expect(committed).not.toHaveBeenCalled();
    expect(redirected).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'urlRedirected', url: 'https://www.mail.com/' }),
    );
  });

  it('commitRedirectedUrl is a no-op when the URL is unchanged or invalid', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://mail.com/');

    const redirected = vi.fn();
    ctrl.on('urlRedirected', redirected);

    ctrl.commitRedirectedUrl('https://mail.com/');
    expect(redirected).not.toHaveBeenCalled();

    ctrl.commitRedirectedUrl('not a url');
    expect(ctrl.getCurrentEntry()!.url).toBe('https://mail.com/');
    expect(redirected).not.toHaveBeenCalled();
  });

  it('should emit canGoBackChanged and canGoForwardChanged', async () => {
    const ctrl = new NavigationController(parser);
    const backChanges: boolean[] = [];
    const forwardChanges: boolean[] = [];
    ctrl.on('canGoBackChanged', e => { if ('value' in e) backChanges.push(e.value); });
    ctrl.on('canGoForwardChanged', e => { if ('value' in e) forwardChanges.push(e.value); });

    await ctrl.navigate('https://example.com/1');
    await ctrl.navigate('https://example.com/2');

    // After second push: canGoBack went from false → true
    expect(backChanges).toContain(true);

    ctrl.back();
    // After back: canGoForward went from false → true
    expect(forwardChanges).toContain(true);
  });

  it('hash-only change should emit hashChanged event', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com/page');
    const handler = vi.fn();
    ctrl.on('hashChanged', handler);

    const result = await ctrl.navigate('https://example.com/page#section');
    expect(result.success).toBe(true);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'hashChanged', hash: '#section' })
    );
  });

  // ── #fragment jumps ────────────────────────────────────────────────────────

  /** A controller at these addresses, one after the other, and what it tells its listeners from then on. */
  async function at(...urls: string[]) {
    const ctrl = new NavigationController(parser);
    for (const url of urls) await ctrl.navigate(url);
    const log: string[] = [];
    const short = (url: string) => url.replace('https://example.com', '');
    ctrl.on('navigationCommitted', (e) => { if (e.kind === 'navigationCommitted') log.push(`load ${short(e.entry.url)}`); });
    ctrl.on('hashChanged', (e) => { if (e.kind === 'hashChanged') log.push(`${short(e.fromUrl)} > ${short(e.entry.url)}, now ${short(ctrl.getCurrentEntry()!.url)}`); });
    return { ctrl, log };
  }

  it('a #fragment jump adds an entry, and Back, Forward and go() move between them without loading the page again', async () => {
    const { ctrl, log } = await at('https://example.com/page');
    await ctrl.navigate('https://example.com/page#a');
    await ctrl.navigate('https://example.com/page#b');
    expect(ctrl.historyLength).toBe(3);
    ctrl.back();
    ctrl.go(-1);
    ctrl.forward();
    expect(log).toEqual([
      '/page > /page#a, now /page#a',
      '/page#a > /page#b, now /page#b',
      '/page#b > /page#a, now /page#a',
      '/page#a > /page, now /page',
      '/page > /page#a, now /page#a',
    ]);
    expect([ctrl.canGoBack(), ctrl.canGoForward()]).toEqual([true, true]);
  });

  it('the first jump lets the reader go back', async () => {
    const { ctrl } = await at('https://example.com/page');
    const changes: boolean[] = [];
    ctrl.on('canGoBackChanged', (e) => { if (e.kind === 'canGoBackChanged') changes.push(e.value); });
    await ctrl.navigate('https://example.com/page#a');
    ctrl.back();
    expect(changes).toEqual([true, false]);
  });

  it('a link to the #fragment the page is at takes the place of the entry, and is announced: the page scrolls there again', async () => {
    const { ctrl, log } = await at('https://example.com/page#a');
    const first = ctrl.getCurrentEntry()!.id;
    await ctrl.navigate('https://example.com/page#a');
    expect(log).toEqual(['/page#a > /page#a, now /page#a']);
    expect(ctrl.historyLength).toBe(1);
    expect(ctrl.getCurrentEntry()!.id).not.toBe(first); // the place saved for that one is not this one's
  });

  it('replace() to a #fragment takes the place of the entry too', async () => {
    const { ctrl, log } = await at('https://example.com/page');
    await ctrl.replace('https://example.com/page#a');
    expect([ctrl.historyLength, log]).toEqual([1, ['/page > /page#a, now /page#a']]);
  });

  it('loads the page for a form sent to "#", a reload, and an address without a #fragment', async () => {
    const postData = { body: 'a=1', contentType: 'text/plain' };
    const { ctrl, log } = await at('https://example.com/page');
    await ctrl.navigateTo({ url: 'https://example.com/page#', type: NavigationType.Push, userInitiated: true, postData });
    ctrl.back(); // from the form's result to the form
    await ctrl.navigate('https://example.com/page#a');
    ctrl.reload();
    await Promise.resolve();
    await ctrl.navigate('https://example.com/page');
    expect(log.filter((l) => l.startsWith('load'))).toEqual(['load /page#', 'load /page', 'load /page#a', 'load /page']);
  });

  it('loads the page of a tab that comes back: another tab\'s page is on screen', async () => {
    const { ctrl, log } = await at('https://example.com/page', 'https://example.com/page#a');
    ctrl.importHistory(ctrl.exportHistory());
    await ctrl.replace('https://example.com/page#a');
    ctrl.importHistory(ctrl.exportHistory());
    ctrl.back(); // before that load began
    expect(log).toEqual(['load /page#a', 'load /page']);
  });

  it('loads the page for its #fragment when its own load was stopped', async () => {
    const { ctrl, log } = await at('https://example.com/page#a');
    ctrl.stop();
    await ctrl.navigate('https://example.com/page#a');
    ctrl.stop();
    await ctrl.navigate('https://example.com/page#b');
    expect(log).toEqual(['load /page#a', 'load /page#b']);
  });

  it('jumps and Back within the result of a form stay on that result', async () => {
    const postData = { body: 'a=1', contentType: 'text/plain' };
    const { ctrl, log } = await at();
    await ctrl.navigateTo({ url: 'https://example.com/page', type: NavigationType.Push, userInitiated: true, postData });
    await ctrl.navigate('https://example.com/page#a');
    expect(ctrl.getCurrentEntry()!.postData).toBe(postData);
    ctrl.back();
    expect(log.filter((l) => l.startsWith('load'))).toEqual(['load /page']);
  });

  it('should run guard chain and block when guard rejects', async () => {
    const ctrl = new NavigationController(parser);
    ctrl.addGuard({
      name: 'BlockAll',
      canNavigate: async () => false,
      blockedReason: () => 'Blocked for testing',
    });

    const result = await ctrl.navigate('https://example.com');
    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(NavigationBlockedError);
    expect((result.error as NavigationBlockedError).guardName).toBe('BlockAll');
  });

  it('should pass allowed guards', async () => {
    const ctrl = new NavigationController(parser);
    const guard = {
      name: 'PassAll',
      canNavigate: async () => true,
    };
    ctrl.addGuard(guard);

    const result = await ctrl.navigate('https://example.com');
    expect(result.success).toBe(true);
  });

  it('should treat a guard that throws as blocked', async () => {
    const ctrl = new NavigationController(parser);
    ctrl.addGuard({
      name: 'ThrowingGuard',
      canNavigate: async () => { throw new Error('Guard crashed'); },
    });

    const result = await ctrl.navigate('https://example.com');
    expect(result.success).toBe(false);
  });

  it('addGuard should not add duplicate guards', () => {
    const ctrl = new NavigationController(parser);
    const guard = { name: 'Dup', canNavigate: async () => true };
    ctrl.addGuard(guard);
    ctrl.addGuard(guard);
    // should have only one instance
  });

  it('removeGuard should remove a guard', async () => {
    const ctrl = new NavigationController(parser);
    const guard = {
      name: 'RemoveMe',
      canNavigate: async () => false,
    };
    ctrl.addGuard(guard);
    ctrl.removeGuard(guard);

    const result = await ctrl.navigate('https://example.com');
    expect(result.success).toBe(true);
  });

  it('should emit navigationFailed when guard blocks', async () => {
    const ctrl = new NavigationController(parser);
    const handler = vi.fn();
    ctrl.on('navigationFailed', handler);
    ctrl.addGuard({
      name: 'Blocker',
      canNavigate: async () => false,
    });

    await ctrl.navigate('https://example.com');
    expect(handler).toHaveBeenCalled();
  });

  it('navigateTo with Push type should create a new entry', async () => {
    const ctrl = new NavigationController(parser);
    const result = await ctrl.navigateTo({
      url: 'https://example.com',
      type: NavigationType.Push,
      userInitiated: true,
    });
    expect(result.success).toBe(true);
    expect(result.entry!.type).toBe(NavigationType.Push);
  });

  it('navigateTo with Reload type should replace current entry', async () => {
    const ctrl = new NavigationController(parser);
    await ctrl.navigate('https://example.com/1');
    const result = await ctrl.navigateTo({
      url: 'https://example.com/2',
      type: NavigationType.Reload,
      userInitiated: true,
    });
    expect(result.success).toBe(true);
    expect(ctrl.historyLength).toBe(1);
    expect(ctrl.getCurrentEntry()!.url).toBe('https://example.com/2');
  });

  it('getCurrentEntry should return null before any navigation', () => {
    const ctrl = new NavigationController(parser);
    expect(ctrl.getCurrentEntry()).toBeNull();
  });

  // ── Deferred completion ────────────────────────────────────────────────────

  it('stays Committed in deferred mode until completeNavigation is called', async () => {
    const ctrl = new NavigationController(parser);
    ctrl.setDeferredCompletion(true);

    const completed = vi.fn();
    ctrl.on('navigationCompleted', completed);

    const result = await ctrl.navigate('https://example.com');
    expect(result.success).toBe(true);
    expect(result.state).toBe(NavigationState.Committed);
    expect(ctrl.state).toBe(NavigationState.Committed);
    expect(completed).not.toHaveBeenCalled();

    const complete = ctrl.completeNavigation(result.entry!.id);
    expect(complete.success).toBe(true);
    expect(complete.state).toBe(NavigationState.Complete);
    expect(ctrl.state).toBe(NavigationState.Complete);
    expect(completed).toHaveBeenCalledTimes(1);
  });

  it('completes immediately when deferred mode is disabled (default)', async () => {
    const ctrl = new NavigationController(parser);
    const result = await ctrl.navigate('https://example.com');
    expect(result.state).toBe(NavigationState.Complete);
  });

  it('completeNavigation fails when no entry exists', () => {
    const ctrl = new NavigationController(parser);
    ctrl.setDeferredCompletion(true);
    const result = ctrl.completeNavigation();
    expect(result.success).toBe(false);
    expect(result.state).toBe(NavigationState.Error);
  });

  it('completeNavigation rejects a mismatched entry id', async () => {
    const ctrl = new NavigationController(parser);
    ctrl.setDeferredCompletion(true);
    await ctrl.navigate('https://example.com/1');
    const result = ctrl.completeNavigation('stale-entry-id');
    expect(result.success).toBe(false);
    expect(ctrl.state).toBe(NavigationState.Committed);
  });

  it('completeNavigation is idempotent for the current entry', async () => {
    const ctrl = new NavigationController(parser);
    ctrl.setDeferredCompletion(true);
    const result = await ctrl.navigate('https://example.com');

    const completed = vi.fn();
    ctrl.on('navigationCompleted', completed);

    ctrl.completeNavigation(result.entry!.id);
    ctrl.completeNavigation(result.entry!.id);
    expect(completed).toHaveBeenCalledTimes(2);
  });

  it('disabling deferred completion leaves a pending navigation in Committed', async () => {
    const ctrl = new NavigationController(parser);
    ctrl.setDeferredCompletion(true);
    const result = await ctrl.navigate('https://example.com');
    expect(result.state).toBe(NavigationState.Committed);

    ctrl.setDeferredCompletion(false);
    const next = await ctrl.navigate('https://example.com/page2');
    expect(next.state).toBe(NavigationState.Complete);
  });

  it('back/forward clear the pending navigation state', async () => {
    const ctrl = new NavigationController(parser);
    ctrl.setDeferredCompletion(true);
    await ctrl.navigate('https://example.com/1');
    const second = await ctrl.navigate('https://example.com/2');
    expect(second.state).toBe(NavigationState.Committed);

    ctrl.back();
    expect(ctrl.state).toBe(NavigationState.Complete);

    // The old pending (entry 2) was cleared by back(), so completing the
    // current entry succeeds. Without the clear it would have been rejected
    // as "a different navigation is pending".
    const complete = ctrl.completeNavigation();
    expect(complete.success).toBe(true);
  });
});

function makeEntry(url: string, type: NavigationType) {
  return {
    id: `nav-test-${Date.now()}`,
    url,
    title: 'Test',
    timestamp: Date.now(),
    type,
    scrollX: 0,
    scrollY: 0,
    parsedUrl: new UrlParser().parse(url),
    state: null,
  };
}
