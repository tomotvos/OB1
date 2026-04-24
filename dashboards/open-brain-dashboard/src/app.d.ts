/// <reference types="@sveltejs/kit" />

declare global {
	namespace App {
		interface Locals {
			user: { authenticated: true } | null;
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}

	// Preferred: server-only MCP credentials (set MCP_URL / MCP_KEY in env).
	// Fallback: PUBLIC_MCP_URL / PUBLIC_MCP_KEY (exposed in browser bundle).
	interface ImportMetaEnv {
		PUBLIC_MCP_URL?: string;
		PUBLIC_MCP_KEY?: string;
	}

	interface ImportMeta {
		env: ImportMetaEnv;
	}
}

export {};
