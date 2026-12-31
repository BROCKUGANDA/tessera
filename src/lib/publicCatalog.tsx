import { createContext, useContext, type ReactNode } from 'react';

/** DOM id for the non-executable JSON data block injected by the SSR server. */
export const PUBLIC_CATALOG_ELEMENT_ID = '__TESSERA_PUBLIC_CATALOG__';

const PublicCatalogContext = createContext<unknown>(null);

/**
 * Supplies the catalog fetched during SSR or read from the injected JSON block
 * on the client. Keeping the same object as initial state avoids the pricing
 * page's loading-to-content layout shift and hydration mismatch.
 */
export function PublicCatalogProvider({ value, children }: { value: unknown; children: ReactNode }) {
  return <PublicCatalogContext.Provider value={value}>{children}</PublicCatalogContext.Provider>;
}

export function readInjectedPublicCatalog<T = unknown>(): T | null {
  if (typeof document === 'undefined') return null;
  const element = document.getElementById(PUBLIC_CATALOG_ELEMENT_ID);
  if (!element) return null;
  try {
    return JSON.parse(element.textContent || '') as T;
  } catch {
    return null;
  }
}

export function useInitialPublicCatalog<T = unknown>(): T | null {
  const value = useContext(PublicCatalogContext);
  if (value != null) return value as T;
  return readInjectedPublicCatalog<T>();
}
