const PRIVATE_MESSAGE_PATH = /^\/c\/([1-9]\d{0,11})\/(?:[1-9]\d*\/)?[1-9]\d*\/?$/;
const TELEGRAM_LINK_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);

export function parseTelegramGroupReference(value: string): string | null {
  const reference = value.trim();
  if (/^-?\d+$/.test(reference)) return reference;

  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(reference) ? reference : `https://${reference}`);
    if (!TELEGRAM_LINK_HOSTS.has(url.hostname) || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) {
      return null;
    }

    // Telegram message links embed the MTProto supergroup ID, not the Bot API dialog ID.
    const channelId = Number(url.pathname.match(PRIVATE_MESSAGE_PATH)?.[1]);
    if (!Number.isSafeInteger(channelId) || channelId > 997_852_516_352) return null;
    return String(-(1_000_000_000_000 + channelId));
  } catch {
    return null;
  }
}
