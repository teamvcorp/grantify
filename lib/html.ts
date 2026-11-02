/**
 * HTML-safety helpers shared by every place that builds HTML as a STRING
 * (print window, emails). Pure functions, no imports — safe in client code.
 *
 * WHY THIS EXISTS: React escapes everything it renders, but a template string
 * passed to `document.write` or sent as an email body gets no such protection.
 * Each of those used to carry its own escaper, and one of them (the print
 * window) did not escape quotes — fine inside element text, but an injection
 * point the moment a value lands inside an attribute like `src="..."`.
 */

/**
 * Escape text for use in HTML element content AND quoted attribute values.
 * Escaping quotes is what makes it attribute-safe: without it, a value like
 * `x" onerror="alert(1)` closes the attribute and adds its own.
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Raster image types we accept for the org logo. SVG is deliberately excluded:
 * an SVG is a document that can carry script, and these logos are written into
 * HTML that runs on our own origin.
 */
export const LOGO_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

/**
 * True only for a COMPLETE base64 data URI of an allowed raster type.
 *
 * Anchored at both ends on purpose. The previous check was
 * `startsWith('data:image/')`, which `data:image/png" onerror="...` passes —
 * a stored XSS for anyone who printed or emailed an application. Matching the
 * whole value against the base64 alphabet leaves no room for a quote, space or
 * angle bracket, so the value can never break out of an attribute.
 */
export function isSafeImageDataUri(value: string): boolean {
  return /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
}
