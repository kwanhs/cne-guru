// Cloudflare Stream's customer-specific iframe URL contains the live input UID.
export function validPlayer(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/[a-f0-9]{32}\/iframe$/.test(
      value,
    )
  );
}
