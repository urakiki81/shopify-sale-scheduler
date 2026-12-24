/**
 * Downloads a CSV from an authenticated Shopify embedded app route using
 * App Bridge's patched `fetch` (which automatically attaches the session token).
 */
export async function downloadAuthenticatedCsv(
  url: string,
  filename = "sale-scheduler-export.csv",
): Promise<boolean> {
  const res = await fetch(url, { method: "GET" });
  if (!res.ok) {
    throw new Error(`Export failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return true;
}
