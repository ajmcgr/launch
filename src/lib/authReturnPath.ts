export function authReturnPath(value: string | null): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return null;
  try {
    const url = new URL(value, 'https://trylaunch.ai');
    return url.origin === 'https://trylaunch.ai' ? url.pathname + url.search + url.hash : null;
  } catch { return null; }
}
