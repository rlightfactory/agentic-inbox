// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/** Reconnect delay: 1s, 2s, 4s ... capped at 5 minutes so a blocked socket stays cheap. */
export function reconnectDelay(attempt: number): number {
	return Math.min(300_000, 1000 * 2 ** attempt);
}

export interface MailboxSocketOptions {
	url: string;
	/** The server said new mail arrived. */
	onMail: () => void;
	/** Refetch once: we reconnected, the tab came back, or a safety timer fired. */
	onCatchUp: () => void;
	pingMs?: number;
	/** No reply to a ping within this long means the connection is dead even if the browser has not noticed. */
	pongTimeoutMs?: number;
	/** Refresh after the tab was hidden at least this long (the socket may have been frozen). */
	staleAfterHiddenMs?: number;
	/** While the socket is down, refetch this often (slow) so a blocked WebSocket never freezes the list. */
	disconnectedPollMs?: number;
	/** Even while connected, refetch this often (very slow) in case a notification was ever lost. */
	safetyRefreshMs?: number;
	backoff?: (attempt: number) => number;
}

/**
 * A WebSocket that tells us when mail arrives. It never relies on that alone:
 *
 * - keep-alive pings with a reply deadline detect half-open connections;
 * - it reconnects with backoff and refetches once on every reconnect;
 * - a slow poll runs while it is disconnected, and a very slow safety refresh
 *   runs while connected, so a missed push is only ever a short delay.
 *
 * Contains no React so it can be tested on its own. Returns a function that
 * closes it for good.
 */
export function connectMailboxEvents(options: MailboxSocketOptions): () => void {
	const {
		url,
		onMail,
		onCatchUp,
		pingMs = 30_000,
		pongTimeoutMs = 10_000,
		staleAfterHiddenMs = 60_000,
		disconnectedPollMs = 300_000,
		safetyRefreshMs = 1_800_000,
		backoff = reconnectDelay,
	} = options;

	let socket: WebSocket | null = null;
	let stopped = false;
	let attempt = 0;
	let pingTimer: ReturnType<typeof setInterval> | undefined;
	let pongTimer: ReturnType<typeof setTimeout> | undefined;
	let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	let hiddenAt: number | null = null;

	const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

	const clearPong = () => {
		clearTimeout(pongTimer);
		pongTimer = undefined;
	};

	const handleClosed = (ws: WebSocket) => {
		clearInterval(pingTimer);
		clearPong();
		if (stopped || socket !== ws) return;
		reconnectTimer = setTimeout(connect, backoff(attempt++));
	};

	/** The connection stopped answering: abandon it without waiting for the browser to notice. */
	const dropDead = (ws: WebSocket) => {
		if (stopped || socket !== ws) return;
		ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
		try {
			ws.close();
		} catch {
			// already gone
		}
		handleClosed(ws);
	};

	function connect() {
		if (stopped) return;
		const ws = new WebSocket(url);
		socket = ws;

		ws.onopen = () => {
			const reconnected = attempt > 0;
			attempt = 0;
			// Mail may have arrived while we were disconnected.
			if (reconnected) onCatchUp();
			clearInterval(pingTimer);
			// The Durable Object answers pings without waking up, so this is free.
			pingTimer = setInterval(() => {
				if (ws.readyState !== WebSocket.OPEN) return;
				ws.send("ping");
				// Start the reply deadline only if none is running; a new ping must not
				// push back the deadline of an unanswered one.
				if (pongTimer === undefined) {
					pongTimer = setTimeout(() => {
						pongTimer = undefined;
						dropDead(ws);
					}, pongTimeoutMs);
				}
			}, pingMs);
		};

		ws.onmessage = (event) => {
			clearPong(); // any message proves the connection is alive
			if (event.data === "pong") return;
			try {
				const message = JSON.parse(String(event.data)) as { type?: string };
				if (message.type === "mail") onMail();
			} catch {
				// Not one of our messages.
			}
		};

		ws.onerror = () => ws.close();
		ws.onclose = () => handleClosed(ws);
	}

	const onVisibility = () => {
		if (document.visibilityState === "hidden") {
			hiddenAt = Date.now();
			return;
		}
		if (hiddenAt !== null && Date.now() - hiddenAt > staleAfterHiddenMs) onCatchUp();
		hiddenAt = null;
		// Back on a dead socket: reconnect now instead of waiting out the backoff.
		if (socket && socket.readyState === WebSocket.CLOSED && !stopped) {
			clearTimeout(reconnectTimer);
			attempt = 0;
			connect();
		}
	};

	// Slow fallback while the socket is down (e.g. WebSockets blocked by a proxy).
	const disconnectedPoll = setInterval(() => {
		if (visible() && (!socket || socket.readyState !== WebSocket.OPEN)) onCatchUp();
	}, disconnectedPollMs);
	// Very slow safety net even while connected, in case a push was ever lost.
	const safetyRefresh = setInterval(() => {
		if (visible()) onCatchUp();
	}, safetyRefreshMs);

	if (typeof document !== "undefined") {
		document.addEventListener("visibilitychange", onVisibility);
	}
	connect();

	return () => {
		stopped = true;
		if (typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", onVisibility);
		}
		clearInterval(pingTimer);
		clearInterval(disconnectedPoll);
		clearInterval(safetyRefresh);
		clearPong();
		clearTimeout(reconnectTimer);
		socket?.close();
	};
}
