export interface EmailMessage {
  to: { email: string; name?: string };
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface SentEmail {
  messageId?: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<SentEmail>;
}
