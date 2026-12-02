/** The notification to show for what a push brought. */
export function notificationOf(data: string | undefined): { readonly title: string; readonly options: NotificationOptions } {
  try {
    const { title, body, tag } = JSON.parse(data ?? "") as Record<string, unknown>;
    if (typeof title === "string" && typeof body === "string" && typeof tag === "string") return { title, options: { body, tag, icon: "icon.png" } };
  } catch {
    // Shown as something unread, below.
  }
  return { title: "Your Pond", options: { body: "Open Mayfly to see what it needs.", icon: "icon.png" } };
}
