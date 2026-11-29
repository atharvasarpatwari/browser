/**
 * Tab group manager — manages groupings of tabs within windows.
 * Supports drag-and-drop grouping, collapsible panels, and memory optimization
 * by suspending inactive groups.
 *
 * OOP PRINCIPLES
 * ─────────────────────
 *  Single-Resp.     Only manages tab group membership and layout.
 *  Encapsulation    Group state is private; callers use public API.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { IDisposable } from '../../app/dependency-container';
import type { ITabManager } from './tab-manager';

/** Tab group membership. */
interface TabGroupMember {
  /** The tab ID. */
  readonly tabId: string;
  /** The window ID containing the tab. */
  readonly windowId: string;
  /** Index of the tab within the group. */
  readonly index: number;
}

/** Configuration for a tab group. */
interface TabGroupConfig {
  /** Unique group identifier. */
  readonly id: string;
  /** Human-readable label. */
  readonly label: string;
  /** Whether the group is collapsible. */
  readonly collapsible: boolean;
  /** Whether the group is currently collapsed. */
  readonly collapsed?: boolean;
  /** Color for the group badge. */
  readonly badgeColor?: string;
}

/** State of a tab group. */
type TabGroupState = 'active' | 'collapsed' | 'suspended';

/** Tab group model.
 *  Represents a collection of tabs that can be manipulated as a unit.
 */
export class TabGroup implements IDisposable {
  readonly id: string;
  readonly label: string;
  readonly collapsible: boolean;
  private members: TabGroupMember[] = [];
  private state: TabGroupState = 'active';
  private collapsed = false;
  private badgeColor: string | undefined;

  constructor(config: TabGroupConfig) {
    this.id = config.id;
    this.label = config.label;
    this.collapsible = !!config.collapsible;
    this.badgeColor = config.badgeColor;
  }

  /** Add a tab to the group. */
  addMember(member: TabGroupMember): void {
    // Check if already a member
    if (this.members.some(m => m.tabId === member.tabId)) {
      return;
    }
    this.members.push(member);
    this.sortMembers();
    console.log(`[TabGroup ${this.id}] added member ${member.tabId}`);
  }

  /** Remove a tab from the group. */
  removeMember(tabId: string): void {
    const index = this.members.findIndex(m => m.tabId === tabId);
    if (index >= 0) {
      this.members.splice(index, 1);
      console.log(`[TabGroup ${this.id}] removed member ${tabId}`);
    }
  }

  /** Get all members in the group. */
  getMembers(): TabGroupMember[] {
    return [...this.members];
  }

  /** Get the number of tabs in the group. */
  get size(): number {
    return this.members.length;
  }

  /** Check if a tab is a member of this group. */
  hasMember(tabId: string): boolean {
    return this.members.some(m => m.tabId === tabId);
  }

  /** Collapse the group. */
  collapse(): void {
    if (this.collapsible) {
      this.collapsed = true;
      this.state = 'collapsed';
      console.log(`[TabGroup ${this.id}] collapsed`);
    }
  }

  /** Expand the group. */
  expand(): void {
    if (this.collapsed) {
      this.collapsed = false;
      this.state = 'active';
      console.log(`[TabGroup ${this.id}] expanded`);
    }
  }

  /** Toggle collapse/expand state. */
  toggle(): void {
    if (this.collapsible) {
      this.collapsed ? this.expand() : this.collapse();
    }
  }

  /** Get the current state. */
  getState(): TabGroupState {
    return this.state;
  }

  /** Sort members by index. */
  private sortMembers(): void {
    this.members.sort((a, b) => a.index - b.index);
  }

  /** Suspend the group (free resources). */
  suspend(): void {
    this.state = 'suspended';
    console.log(`[TabGroup ${this.id}] suspended — ${this.members.length} tabs`);
    // In a real implementation, this would suspend JS contexts, etc.
  }

  /** Reactivate a suspended group. */
  reactivate(): void {
    this.state = 'active';
    console.log(`[TabGroup ${this.id}] reactivated`);
  }

  /** Dispose of the tab group. */
  dispose(): void {
    this.members.length = 0;
    this.state = 'active';
  }
}

/** Tab group manager — manages all tab groups across windows.
 *  Handles creation, destruction, and coordination of groups.
 */
export class TabGroupManager implements IDisposable {
  private readonly groups: Map<string, TabGroup> = new Map();
  private readonly tabManager: ITabManager;
  private readonly onGroupChangedCallbacks: ((group: TabGroup, action: 'add' | 'remove' | 'toggle') => void)[] = [];

  constructor(tabManager: ITabManager) {
    this.tabManager = tabManager;
  }

  /** Create a new tab group. */
  createGroup(config: TabGroupConfig): TabGroup {
    const group = new TabGroup(config);
    this.groups.set(group.id, group);
    this.notifyGroupChanged(group, 'add');
    console.log(`[TabGroupManager] created group ${config.id}: ${config.label}`);
    return group;
  }

  /** Get a tab group by ID. */
  getGroup(id: string): TabGroup | undefined {
    return this.groups.get(id);
  }

  /** Get all tab groups. */
  getAllGroups(): TabGroup[] {
    return [...this.groups.values()];
  }

  /** Add a tab to a group. */
  addTabToGroup(tabId: string, groupId: string, windowId: string): void {
    const group = this.groups.get(groupId);
    if (!group) {
      console.warn(`[TabGroupManager] group ${groupId} not found`);
      return;
    }
    group.addMember({ tabId, windowId, index: group.size });
    this.notifyGroupChanged(group, 'add');
  }

  /** Remove a tab from a group. */
  removeTabFromGroup(tabId: string, groupId: string): void {
    const group = this.groups.get(groupId);
    if (!group) {
      console.warn(`[TabGroupManager] group ${groupId} not found`);
      return;
    }
    group.removeMember(tabId);
    this.notifyGroupChanged(group, 'remove');
  }

  /** Toggle collapse/expand state of a group. */
  toggleGroup(groupId: string): void {
    const group = this.groups.get(groupId);
    if (!group) {
      console.warn(`[TabGroupManager] group ${groupId} not found`);
      return;
    }
    group.toggle();
    this.notifyGroupChanged(group, 'toggle');
  }

  /** Suspend all inactive groups. */
  suspendInactiveGroups(): void {
    for (const group of this.groups.values()) {
      if (group.getState() === 'active' && group.size < 2) {
        group.suspend();
      }
    }
  }

  /** Reactivate all suspended groups. */
  reactivateAllGroups(): void {
    for (const group of this.groups.values()) {
      if (group.getState() === 'suspended') {
        group.reactivate();
      }
    }
  }

  /** Notify all listeners that a group changed. */
  private notifyGroupChanged(group: TabGroup, action: 'add' | 'remove' | 'toggle'): void {
    for (const callback of this.onGroupChangedCallbacks) {
      try {
        callback(group, action);
      } catch (err) {
        console.error('Error in tab group changed callback:', err);
      }
    }
  }

  /** Register a callback for group changes. */
  onGroupChanged(callback: (group: TabGroup, action: 'add' | 'remove' | 'toggle') => void): void {
    this.onGroupChangedCallbacks.push(callback);
  }

  /** Dispose of the tab group manager. */
  dispose(): void {
    this.groups.clear();
    this.onGroupChangedCallbacks.length = 0;
  }
}