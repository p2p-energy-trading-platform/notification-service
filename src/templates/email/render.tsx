import { render } from 'react-email';

import type { Category } from '../../features/preferences/defaults.js';
import { isAllowedWebPath } from '../define.js';
import { createFormatter, DEFAULT_LOCALE, type FormatOptions } from '../format.js';
import { getNotificationType } from '../registry.js';
import { NotificationEmail } from './notification-email.js';

const MANAGE_PATH = '/notifications';

const UNSUBSCRIBE_LABELS: Record<Exclude<Category, 'security'>, string> = {
  trading: 'Unsubscribe from trading emails',
  device_alerts: 'Unsubscribe from device alert emails',
  market_alerts: 'Unsubscribe from market alert emails',
  product_news: 'Unsubscribe from product news emails',
};

export interface EmailOptions extends FormatOptions {
  webAppUrl: string;
  companyAddress: string;
  unsubscribeUrl?: string | undefined;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function createEmail(type: string, data: unknown, options: EmailOptions) {
  const definition = getNotificationType(type);
  const content = definition.email(definition.schema.parse(data), createFormatter(options));

  if (!isAllowedWebPath(content.button.path)) {
    throw new Error(`${type}: email link must be a relative path, got "${content.button.path}"`);
  }

  const element = (
    <NotificationEmail
      content={content}
      locale={options.locale || DEFAULT_LOCALE}
      buttonUrl={new URL(content.button.path, options.webAppUrl).href}
      manageUrl={new URL(MANAGE_PATH, options.webAppUrl).href}
      unsubscribe={
        options.unsubscribeUrl && definition.category !== 'security'
          ? { url: options.unsubscribeUrl, label: UNSUBSCRIBE_LABELS[definition.category] }
          : undefined
      }
      companyAddress={options.companyAddress}
    />
  );

  return { subject: content.subject, element };
}

export async function renderEmail(
  type: string,
  data: unknown,
  options: EmailOptions,
): Promise<RenderedEmail> {
  const { subject, element } = createEmail(type, data, options);

  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);

  return { subject, html, text };
}
