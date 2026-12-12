/**
 * The message to show for a failed API response, or null when it succeeded.
 * Routes reply with `{ error }` (400 for bad fields, 409 for a duplicate, 415
 * from the request guard); anything else gets a status-based fallback.
 */
export async function responseError(res: Response, action = "save"): Promise<string | null> {
  if (res.ok) return null;
  let message: string | null = null;
  try {
    const body = await res.json();
    if (body && typeof body.error === "string" && body.error.trim()) message = body.error.trim();
  } catch { /* not JSON */ }
  if (message) return message;
  if (res.status === 409) return `Could not ${action}: it already exists.`;
  return `Could not ${action} (HTTP ${res.status}).`;
}
