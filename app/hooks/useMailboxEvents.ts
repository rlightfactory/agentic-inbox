// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { connectMailboxEvents } from "~/lib/mailbox-socket";
import { queryKeys } from "~/queries/keys";

/**
 * Keep the open mailbox up to date without polling.
 *
 * The mailbox's Durable Object holds a hibernating WebSocket and sends a
 * message when mail arrives; only then do we refetch the list. While idle this
 * costs no database reads. If the socket drops we reconnect with backoff and
 * refresh once to catch up. The manual refresh button keeps working either way.
 */
export function useMailboxEvents(mailboxId: string | undefined) {
	const queryClient = useQueryClient();

	useEffect(() => {
		if (!mailboxId || typeof window === "undefined" || !("WebSocket" in window)) return;

		let flushTimer: ReturnType<typeof setTimeout> | undefined;
		/** Batch bursts of notifications into one refetch. */
		const refresh = () => {
			clearTimeout(flushTimer);
			flushTimer = setTimeout(() => {
				queryClient.invalidateQueries({ queryKey: ["emails", mailboxId] });
				queryClient.invalidateQueries({ queryKey: queryKeys.folders.list(mailboxId) });
			}, 400);
		};

		const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
		const stop = connectMailboxEvents({
			url: `${scheme}//${window.location.host}/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/events`,
			onMail: refresh,
			onCatchUp: refresh,
		});

		return () => {
			clearTimeout(flushTimer);
			stop();
		};
	}, [mailboxId, queryClient]);
}
