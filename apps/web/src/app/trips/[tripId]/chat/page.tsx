"use client";

import { useParams } from "next/navigation";
import { ChatPanel } from "@/components/chat-panel";
import { RequireAuth } from "@/components/shell";

/**
 * Trip chat (feature 7). On phones it covers the screen, with the message box pinned to the bottom; on wide
 * screens it is a column the height of the window (the Chat tab there opens it as a panel beside the page instead).
 */
export default function ChatPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <div className="fixed inset-y-0 left-14 right-0 z-20 flex flex-col lg:static lg:mx-auto lg:my-4 lg:h-[calc(100dvh-2rem)] lg:max-w-2xl lg:overflow-hidden lg:rounded-xl lg:border lg:border-line">
        <ChatPanel tripId={tripId} />
      </div>
    </RequireAuth>
  );
}
