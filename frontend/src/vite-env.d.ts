/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the NEXORA REST API. Defaults to "/api" (proxied by Vite in development). */
  readonly VITE_API_BASE_URL?: string
  /** Target of the Vite dev-server proxy for /api. Defaults to http://localhost:4000. */
  readonly VITE_DEV_API_PROXY_TARGET?: string
  /** Chain id of the target network. Polygon Amoy is 80002. */
  readonly VITE_CHAIN_ID?: string
  /** Block explorer base URL used for transaction links. */
  readonly VITE_EXPLORER_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
