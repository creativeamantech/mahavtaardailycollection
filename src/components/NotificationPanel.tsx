/* eslint-disable react-refresh/only-export-components -- Shared Drive URL helpers are intentionally exported beside the notification UI that uses them. */
import { useAppConfig } from "@/hooks/useAppConfig";

function isPriorityForExecutive(text: string, name: string) {
  if (!name) return false;
  const normalizedText = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const normalizedName = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return normalizedName.length > 0 && normalizedText.includes(` ${normalizedName} `);
}

// Compact banner showing the latest active notification. Uses the shared
// app-config query, so no extra API call per page.
export function NotificationPanel({ className = "" }: { className?: string }) {
  const { activeNotification, session } = useAppConfig();
  if (!activeNotification) return null;
  const isPriority =
    session?.role === "Executive" && isPriorityForExecutive(activeNotification.text, session.name);

  return (
    <div
      className={`rounded-xl border border-[#edd068] bg-[#fef9e7] p-3.5 text-foreground shadow-xs print:hidden ${className}`}
    >
      <div className="flex items-center gap-2">
        <p className="text-xs font-bold uppercase tracking-wide text-[#5d2172]">Notification</p>
        {isPriority && (
          <span className="rounded bg-red-100 px-2 py-0.5 text-[10px] font-extrabold tracking-wide text-red-800">
            YOUR PRIORITY
          </span>
        )}
      </div>
      {activeNotification.text !== "" && (
        <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-snug text-foreground">
          {activeNotification.text}
        </p>
      )}
      {activeNotification.imageUrl !== "" && (
        <a
          href={toDriveViewUrl(activeNotification.imageUrl)}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-block max-w-full text-sm font-semibold text-primary underline"
        >
          <img
            src={toDirectDriveUrl(activeNotification.imageUrl)}
            alt="Notification attachment"
            loading="lazy"
            decoding="async"
            className="max-h-48 w-full max-w-xs rounded-lg border border-border bg-white object-contain"
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
          />
          <span className="mt-1 inline-block">View attachment</span>
        </a>
      )}
    </div>
  );
}

function extractDriveFileId(url: string): string {
  if (!url) return "";
  let pathname = url;
  let queryId = "";
  try {
    const parsed = new URL(url);
    pathname = parsed.pathname;
    queryId = parsed.searchParams.get("id") ?? "";
  } catch {
    // Relative /receipt/<fileId> paths are handled by the path matcher below.
  }
  const match = pathname.match(/\/(?:receipt|d)\/([A-Za-z0-9_-]{20,100})(?:\/|$)/);
  const fileId = queryId || match?.[1] || "";
  return /^[A-Za-z0-9_-]{20,100}$/.test(fileId) ? fileId : "";
}

export function toDirectDriveUrl(url: string) {
  if (!url) return "";
  const fileId = extractDriveFileId(url);
  return fileId ? `/receipt/${fileId}` : url;
}

export function toDriveViewUrl(url: string) {
  if (!url) return "";
  const fileId = extractDriveFileId(url);
  return fileId ? `https://drive.google.com/file/d/${fileId}/view` : url;
}
