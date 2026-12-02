// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Gmail-style conversation grouping, as plain functions.
 *
 * Every message gets a conversation id, decided in two steps:
 * 1. Explicit threading wins: all messages sharing a thread id always belong
 *    together, even if one of them has no subject or the subject changed.
 * 2. Threads are then merged with each other by normalized subject plus the
 *    other party (the sender for received mail, the first recipient for Sent
 *    and Drafts, with merged contact addresses counted as one person), so
 *    replies without usable threading headers still join the conversation.
 *
 * A thread takes the key of its earliest message that has a subject; a thread
 * with no subject at all is keyed by its thread id.
 *
 * This module has no dependencies so it can run inside the Durable Object and
 * be tested on its own. Both the bulk recompute and the per-message insert path
 * go through it, which keeps the two in agreement.
 */

/** Folders whose "other party" is the recipient rather than the sender. */
const OUTGOING_FOLDERS = new Set(["sent", "draft"]);

const SUBJECT_PREFIX_RE = /^(?:\s*(?:re|fwd?|fw|aw|wg|r[eé]f|sv)\s*:\s*)+/i;

/** Lowercased subject without leading Re:/Fwd:/AW:/WG:/Réf:/SV: prefixes. */
export function normalizeSubject(subject: string | null | undefined): string {
	return (subject ?? "").replace(SUBJECT_PREFIX_RE, "").trim().toLowerCase();
}

/** The address of the other party in a message, lowercased. */
export function counterpartOf(
	folderId: string | null | undefined,
	sender: string | null | undefined,
	recipient: string | null | undefined,
): string {
	let raw: string;
	if (folderId && OUTGOING_FOLDERS.has(folderId)) {
		const first = (recipient ?? "").split(",")[0] ?? "";
		raw = first;
	} else {
		raw = sender ?? "";
	}
	const angle = raw.match(/<([^>]+)>/);
	return (angle ? angle[1] : raw).trim().toLowerCase();
}

export interface ConversationRow {
	id: string;
	thread_id: string | null;
	subject: string | null;
	folder_id: string | null;
	sender: string | null;
	recipient: string | null;
	date: string | null;
}

/** `normalized subject \x1f other party`, or null when the message has no subject. */
export function subjectKeyOf(
	row: Pick<ConversationRow, "subject" | "folder_id" | "sender" | "recipient">,
	aliases: Map<string, string>,
): string | null {
	const ns = normalizeSubject(row.subject);
	if (!ns) return null;
	const cp = counterpartOf(row.folder_id, row.sender, row.recipient);
	return `${ns}\x1f${aliases.get(cp) ?? cp}`;
}

/** Conversation id for every message, computed from scratch. */
export function assignConversationIds(
	rows: ConversationRow[],
	aliases: Map<string, string>,
): Map<string, string> {
	const byThread = new Map<string, ConversationRow[]>();
	for (const row of rows) {
		const tkey = row.thread_id || row.id;
		const list = byThread.get(tkey);
		if (list) list.push(row);
		else byThread.set(tkey, [row]);
	}

	const result = new Map<string, string>();
	for (const [tkey, members] of byThread) {
		members.sort((a, b) => {
			const da = a.date ?? "";
			const db = b.date ?? "";
			if (da !== db) return da < db ? -1 : 1;
			return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
		});
		let key = tkey;
		for (const member of members) {
			const subjectKey = subjectKeyOf(member, aliases);
			if (subjectKey) {
				key = subjectKey;
				break;
			}
		}
		for (const member of members) result.set(member.id, key);
	}
	return result;
}

/**
 * Conversation id for one newly inserted message.
 *
 * @param existingThreadKey the conversation id already used by other messages
 *   of the same thread, or null when this is the first message of its thread.
 * @returns the id to store, and `rekeyFrom` when the messages already stored
 *   under that old id must move to the new one. That happens when a thread so
 *   far had no subject (so it was keyed by its thread id) and this message is
 *   the first to carry one, which is the same result a full recompute gives.
 */
export function conversationIdForNewMessage(
	row: Pick<ConversationRow, "id" | "thread_id" | "subject" | "folder_id" | "sender" | "recipient">,
	existingThreadKey: string | null,
	aliases: Map<string, string>,
): { id: string; rekeyFrom?: string } {
	const tkey = row.thread_id || row.id;
	const subjectKey = subjectKeyOf(row, aliases);
	if (existingThreadKey) {
		if (subjectKey && existingThreadKey === tkey) {
			return { id: subjectKey, rekeyFrom: existingThreadKey };
		}
		return { id: existingThreadKey };
	}
	return { id: subjectKey ?? tkey };
}
