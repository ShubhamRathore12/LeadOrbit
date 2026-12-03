/** Last 10 digits — robust key for matching "+91 98xxx", "098xxx", "91-98xxx" etc. */
export function normPhone(p?: string | null): string | null {
  const d = (p ?? '').replace(/\D/g, '');
  return d.length >= 7 ? d.slice(-10) : null;
}
/** E.164-ish digits for WhatsApp/Twilio. 10-digit numbers get the default country code. */
export function toIntl(p: string, defaultCc = '91'): string {
  const d = p.replace(/\D/g, '').replace(/^0+/, '');
  return d.length === 10 ? defaultCc + d : d;
}
