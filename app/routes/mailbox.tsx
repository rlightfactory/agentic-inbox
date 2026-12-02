// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useEffect, useRef, useState } from "react";
import { Outlet, useParams } from "react-router";
import AgentSidebar from "~/components/AgentSidebar";
import CommandPalette from "~/components/CommandPalette";
import ComposeEmail from "~/components/ComposeEmail";
import Header from "~/components/Header";
import ShortcutsDialog from "~/components/ShortcutsDialog";
import Sidebar from "~/components/Sidebar";
import { useFolders } from "~/queries/folders";
import { useMailbox } from "~/queries/mailboxes";
import { useMailboxEvents } from "~/hooks/useMailboxEvents";
import { useShortcuts } from "~/hooks/useShortcuts";
import { useUIStore } from "~/hooks/useUIStore";

export default function MailboxRoute() {
	const { mailboxId } = useParams<{ mailboxId: string }>();
	// Prefetch mailbox data for child components
	const { data: mailbox } = useMailbox(mailboxId);
	const { data: folders = [] } = useFolders(mailboxId);
	const [showShortcuts, setShowShortcuts] = useState(false);
	// Refresh the list when mail arrives (pushed by the server) instead of polling.
	useMailboxEvents(mailboxId);
	useShortcuts({ "?": () => setShowShortcuts(true) });

	// Cmd/Ctrl+K toggles the command palette (works even while typing).
	const { isCommandPaletteOpen, openCommandPalette, closeCommandPalette } = useUIStore();
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				if (isCommandPaletteOpen) closeCommandPalette();
				else openCommandPalette();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [isCommandPaletteOpen, openCommandPalette, closeCommandPalette]);

	// Unread count in the browser tab title, e.g. "(24) support@example.com".
	const inboxUnread = folders.find((f) => f.id === "inbox")?.unreadCount ?? 0;
	useEffect(() => {
		const base = mailbox?.email ?? "Inbox";
		document.title = inboxUnread > 0 ? `(${inboxUnread}) ${base}` : base;
	}, [inboxUnread, mailbox?.email]);
	const prevMailboxIdRef = useRef<string | undefined>(undefined);
	const {
		isSidebarOpen,
		closeSidebar,
		isAgentPanelOpen,
		closeAgentPanel,
		closePanel,
		closeComposeModal,
	} = useUIStore();

	useEffect(() => {
		if (
			prevMailboxIdRef.current &&
			mailboxId &&
			prevMailboxIdRef.current !== mailboxId
		) {
			closePanel();
			closeComposeModal();
			closeSidebar();
		}

		prevMailboxIdRef.current = mailboxId;
	}, [mailboxId, closeComposeModal, closePanel, closeSidebar]);

	// The agent panel defaults open for the desktop inline column. On small
	// screens it renders as a full-height overlay, so collapse it on first
	// mount to avoid covering the inbox before the user asks for it.
	const agentPanelInitRef = useRef(false);
	useEffect(() => {
		if (agentPanelInitRef.current) return;
		agentPanelInitRef.current = true;
		if (
			typeof window !== "undefined" &&
			window.matchMedia("(max-width: 1023px)").matches
		) {
			closeAgentPanel();
		}
	}, [closeAgentPanel]);

	return (
		<div className="flex h-screen overflow-hidden">
			{/* Mobile sidebar overlay backdrop */}
			{isSidebarOpen && (
				<div
					className="fixed inset-0 z-30 bg-black/30 md:hidden"
					onClick={closeSidebar}
					onKeyDown={(e) => e.key === "Escape" && closeSidebar()}
					role="button"
					tabIndex={-1}
					aria-label="Close sidebar"
				/>
			)}

			{/* Sidebar: hidden on mobile by default, shown as overlay when open */}
			<div
				className={`fixed inset-y-0 left-0 z-40 w-64 transform transition-transform duration-200 ease-in-out md:relative md:translate-x-0 md:z-0 ${
					isSidebarOpen ? "translate-x-0" : "-translate-x-full"
				}`}
			>
				<Sidebar />
			</div>

			{/* Main content */}
			<div className="flex-1 flex flex-col min-w-0 bg-kumo-base">
				<Header />
				<main className="flex-1 overflow-hidden">
					<Outlet />
				</main>
			</div>

			{/* Agent + MCP sidebar -- inline column on desktop, overlay drawer on mobile */}
			{isAgentPanelOpen && (
				<>
					<div
						className="fixed inset-0 z-30 bg-black/30 lg:hidden"
						onClick={closeAgentPanel}
						onKeyDown={(e) => e.key === "Escape" && closeAgentPanel()}
						role="button"
						tabIndex={-1}
						aria-label="Close agent panel"
					/>
					<div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[380px] flex-col border-l border-kumo-line bg-kumo-base overflow-hidden lg:relative lg:z-0 lg:w-[380px] lg:max-w-none lg:shrink-0">
						<AgentSidebar />
					</div>
				</>
			)}

			<ComposeEmail />
			<ShortcutsDialog open={showShortcuts} onOpenChange={setShowShortcuts} />
			<CommandPalette onShowShortcuts={() => setShowShortcuts(true)} />
		</div>
	);
}
