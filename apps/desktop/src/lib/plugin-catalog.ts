import type { CatalogPlugin } from '@glossa/core'

// Loader and execution hosts share catalog state without importing one another.
let catalog: CatalogPlugin[] = []

/** Validated manifests, including disabled or failed entries for diagnostics. */
export const userPluginCatalog = (): CatalogPlugin[] => [...catalog]

export const replaceUserPluginCatalog = (entries: readonly CatalogPlugin[]): void => {
  catalog = [...entries]
}

export const appendUserPluginCatalog = (entry: CatalogPlugin): void => {
  catalog.push(entry)
}

export const removeUserPluginCatalog = (pluginId: string): void => {
  catalog = catalog.filter((entry) => entry.id !== pluginId)
}

export const userPluginManifest = (pluginId: string) =>
  catalog.find((plugin) => plugin.id === pluginId)?.manifest
