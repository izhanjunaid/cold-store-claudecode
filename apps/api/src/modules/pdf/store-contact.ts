// Kept apart from pdf.service: tests replace that module with a stand-in that has only the
// render functions, and the callers still need this.

/**
 * The store's own details under its name on every paper (docs/32 section 2.9): address,
 * phone and tax number, as the owner typed them on the Settings screen. Empty parts are
 * left out; a store that typed none prints as before.
 */
export function storeContact(
  facility: { address?: string | null; phone?: string | null; gstNumber?: string | null } | null | undefined,
): string | null {
  if (!facility) return null;
  const parts = [
    facility.address?.trim(),
    facility.phone?.trim() ? `Tel ${facility.phone.trim()}` : '',
    facility.gstNumber?.trim() ? `NTN / STRN ${facility.gstNumber.trim()}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join('  ·  ') : null;
}
