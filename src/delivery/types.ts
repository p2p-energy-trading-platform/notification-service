import type { Channel } from '../features/preferences/defaults.js';

export interface DeliveryJob {
  id: string;
  notificationId: string;
  userId: string;
  channel: Channel;
  priority: number;
  attempts: number;
}

export interface SendResult {
  providerMessageId?: string;
  skipReason?: string; 
}

export interface ChannelSender {
  readonly channel: Channel;
  send(job: DeliveryJob): Promise<SendResult>;
}
