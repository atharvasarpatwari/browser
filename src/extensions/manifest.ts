/**
 * Extension manifest parser — Manifest v3 inspired subset.
 * Parses the extension.json manifest file and validates required fields.
 */

/** Internal mutable manifest type during parsing (not exported). */
interface _ParsedManifest {
  id: string;
  name: string;
  description?: string;
  version: string;
  minimumNovaVersion?: string;
  apiVersion?: string;
  background?: boolean;
  contentScripts?: boolean;
  permissions?: readonly string[];
  contentScriptMatchUrls?: readonly string[];
  contentStylesheets?: readonly string[];
  optionsPage?: boolean;
  optionsPageUrl?: string;
  disabled?: boolean;
}

/** The public, read-only manifest type exported to consumers. */
export interface ExtensionManifest {
  /** Unique identifier for the extension. */
  readonly id: string;
  /** Human-readable name. */
  readonly name: string;
  /** Short description. */
  readonly description?: string;
  /** Version string (semver recommended). */
  readonly version: string;
  /** Minimum Nova browser version. */
  readonly minimumNovaVersion?: string;
  /** Optional version of the extension API. */
  readonly apiVersion?: string;
  /** Whether the extension runs in a background context. */
  readonly background?: boolean;
  /** Whether the extension uses content scripts. */
  readonly contentScripts?: boolean;
  /** Array of host permission patterns. */
  readonly permissions?: readonly string[];
  /** Array of content script match patterns. */
  readonly contentScriptMatchUrls?: readonly string[];
  /** CSS to inject into matching pages. */
  readonly contentStylesheets?: readonly string[];
  /** Whether the extension declares options page. */
  readonly optionsPage?: boolean;
  /** URL of the options page (if optionsPage is true). */
  readonly optionsPageUrl?: string;
  /** Whether the extension is disabled. */
  readonly disabled?: boolean;
}

/** Parse an extension manifest JSON object into a typed manifest. */
export function parseManifest(raw: Record<string, unknown>): ExtensionManifest {
  const internal: _ParsedManifest = {
    id: raw['id'] as string || '',
    name: raw['name'] as string || '',
    version: raw['version'] as string || '0.0.0',
    background: !!(raw['background'] as boolean),
    contentScripts: !!(raw['contentScripts'] as boolean),
    permissions: raw['permissions'] as readonly string[] | undefined,
    contentScriptMatchUrls: raw['contentScriptMatchUrls'] as readonly string[] | undefined,
    contentStylesheets: raw['contentStylesheets'] as readonly string[] | undefined,
    disabled: !!(raw['disabled'] as boolean),
  };

  // Derive optional fields
  if ('description' in raw) {
    internal.description = raw['description'] as string;
  }
  if ('minimumNovaVersion' in raw) {
    internal.minimumNovaVersion = raw['minimumNovaVersion'] as string;
  }
  if ('apiVersion' in raw) {
    internal.apiVersion = raw['apiVersion'] as string;
  }
  if ('optionsPage' in raw && raw['optionsPage'] === true && 'optionsPageUrl' in raw) {
    internal.optionsPageUrl = raw['optionsPageUrl'] as string;
  }

  // Map internal -> public (read-only)
  const manifest: ExtensionManifest = {
    id: internal.id,
    name: internal.name,
    description: internal.description,
    version: internal.version,
    minimumNovaVersion: internal.minimumNovaVersion,
    apiVersion: internal.apiVersion,
    background: internal.background,
    contentScripts: internal.contentScripts,
    permissions: internal.permissions,
    contentScriptMatchUrls: internal.contentScriptMatchUrls,
    contentStylesheets: internal.contentStylesheets,
    optionsPage: internal.optionsPage,
    optionsPageUrl: internal.optionsPageUrl,
    disabled: internal.disabled,
  };

  return manifest;
}

/** Validate that a required field is present and non-empty. */
export function validateRequired(manifest: ExtensionManifest, field: keyof ExtensionManifest): void {
  const value = manifest[field];
  if (!value) {
    throw new Error(`Extension manifest is missing required field: "${field}"`);
  }
}