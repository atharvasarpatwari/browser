/**
 * Dashboard page — Nova Browser's new-tab-page/dashboard hybrid.
 * Displays quick links, recent activity, and provides access to
 * extensions, settings, and bookmarks.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only renders the dashboard UI layout.
 *  Composition      Built from reusable quick-link tiles.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import type { ITabManager } from '../tabs/tab-manager';

/** Quick link tile configuration. */
interface QuickLink {
  /** Unique identifier for the tile. */
  readonly id: string;
  /** Display label. */
  readonly label: string;
  /** URL to navigate to. */
  readonly url: string;
  /** Optional SVG path or emoji for the icon. */
  readonly icon?: string;
  /** Whether the extension is removable by the user. */
  readonly removable: boolean;
  /** Whether the tile is hidden by default (internal use). */
  hidden: boolean;
}

/** Dashboard state. */
type DashboardState = 'idle' | 'loading' | 'ready' | 'error';

/** Dashboard quick-links configuration (default set). */
const DEFAULT_QUICK_LINKS: QuickLink[] = [
  { id: 'home', label: 'New Tab', url: 'nova://newtab', icon: '✦', removable: false, hidden: false },
  { id: 'search', label: 'Search', url: 'about:blank', icon: '🔍', removable: false, hidden: false },
  { id: 'bookmarks', label: 'Bookmarks', url: 'nova://bookmarks', icon: '🔖', removable: true, hidden: false },
  { id: 'history', label: 'History', url: 'nova://history', icon: '📜', removable: true, hidden: false },
  { id: 'extensions', label: 'Extensions', url: 'nova://extensions', icon: '⚙️', removable: true, hidden: false },
  { id: 'settings', label: 'Settings', url: 'nova://settings', icon: '⚙️', removable: true, hidden: false },
  { id: 'add-home', label: 'Add to Home Screen', url: '/', icon: '📱', removable: false, hidden: false },
];

/** Dashboard page component. */
export class DashboardPage implements IDisposable {
  private readonly tabManager: ITabManager;
  private quickLinks: QuickLink[];
  private state: DashboardState = 'idle';
  private disposed = false;

  constructor(tabManager: ITabManager) {
    this.tabManager = tabManager;
    this.quickLinks = [...DEFAULT_QUICK_LINKS];
  }

  /** Get the current dashboard state. */
  get stateOf(): DashboardState {
    return this.state;
  }

  /** Get the quick links configuration. */
  getQuickLinks(): QuickLink[] {
    return [...this.quickLinks];
  }

  /** Add a custom quick link. */
  addQuickLink(link: Omit<QuickLink, 'id'>): string {
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.quickLinks.push({ id, label: link.label, url: link.url, removable: link.removable !== false, hidden: link.hidden ?? false });
    return id;
  }

  /** Remove a quick link by ID. */
  removeQuickLink(id: string): void {
    this.quickLinks = this.quickLinks.filter(link => link.id !== id);
  }

  /** Hide a quick link by ID. */
  hideQuickLink(id: string): void {
    const link = this.quickLinks.find(l => l.id === id);
    if (link) {
      link.hidden = true;
    }
  }

  /** Show a previously hidden quick link. */
  showQuickLink(id: string): void {
    const link = this.quickLinks.find(l => l.id === id);
    if (link) {
      link.hidden = false;
    }
  }

  /** Render the dashboard HTML markup. */
  render(): string {
    if (this.state === 'error') {
      return this.renderErrorState();
    }

    const visibleLinks = this.quickLinks.filter(link => !link.hidden);

    if (visibleLinks.length === 0) {
      return this.renderEmptyState();
    }

    return `
      <div class="nova-dashboard">
        <header class="nova-dashboard-header">
          <h1 class="nova-mono">Nova Dashboard</h1>
          <p class="nova-subtle">Speed dial and quick access</p>
        </header>

        <section class="nova-dashboard-tiles">
          ${visibleLinks.map(link => this.renderTile(link)).join('')}
        </section>

        ${this.renderFooter()}
      </div>
    `;
  }

  /** Render a single quick-link tile. */
  private renderTile(link: QuickLink): string {
    const safeIcon = link.icon || '🔗';
    return `
      <article class="nova-dashboard-tile" data-id="${link.id}" ${link.removable ? 'data-removable="true"' : ''}>
        <div class="nova-dashboard-tile-icon">${safeIcon}</div>
        <h3 class="nova-dashboard-tile-label">${link.label}</h3>
        <a href="${link.url}" class="nova-dashboard-tile-link" target="_blank"></a>
      </article>
    `;
  }

  /** Render the error state. */
  private renderErrorState(): string {
    return `
      <div class="nova-dashboard-error">
        <p>Failed to load dashboard. Please try again.</p>
        <button class="nova-button" onclick="location.reload()">Retry</button>
      </div>
    `;
  }

  /** Render the empty state (no visible links). */
  private renderEmptyState(): string {
    return `
      <div class="nova-dashboard-empty">
        <p>No quick links available. <a href="nova://settings">Customize</a> your dashboard.</p>
      </div>
    `;
  }

  /** Render the footer with navigation hint. */
  private renderFooter(): string {
    return `
      <footer class="nova-dashboard-footer">
        <p class="nova-subtle">Nova Browser · Version 1.0</p>
      </footer>
    `;
  }

  /** Dispose of the dashboard page. */
  dispose(): void {
    this.disposed = true;
    this.quickLinks.length = 0;
  }
}