export interface PushMessage {
  to: string; // 'ExponentPushToken[xxxx]'
  title: string;
  body: string;
  data: { url?: string }; // deep link opened on tap, e.g. 'gridx://trades/123'
  channelId: string; // Android notification channel, e.g. 'trading'
  ttl: number; // seconds Expo keeps trying while the phone is off
  priority: 'high' | 'normal';
  collapseId?: string; // a newer push with the same id replaces the older one
}

export type PushErrorName = string;

export type PushTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message: string; error?: PushErrorName };

export type PushReceipt =
  | { status: 'ok' }
  | { status: 'error'; message: string; error?: PushErrorName };

export interface PushProvider {
  send(messages: PushMessage[]): Promise<PushTicket[]>; 
  getReceipts(ticketIds: string[]): Promise<Map<string, PushReceipt>>; 
}
