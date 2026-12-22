import { describe, expect, it } from 'vitest';

import { type EmailOptions, renderEmail } from '../../src/templates/email/render.js';
import { notificationTypes } from '../../src/templates/registry.js';
import { samples } from '../fixtures/notification-samples.js';

const TYPES = [...notificationTypes.keys()];

const options: EmailOptions = {
  webAppUrl: 'https://app.gridx.example',
  companyAddress: '1 Test Street, Test City',
};

describe('email templates', () => {
  it.each(TYPES)('%s matches its snapshot', async (type) => {
    const { subject, html, text } = await renderEmail(type, samples[type], options);

    expect(html).toMatchSnapshot('html');
    expect(`Subject: ${subject}\n\n${text}`).toMatchSnapshot('text');
  });

  it.each(TYPES)('%s has the logo, address and manage link in both parts', async (type) => {
    const { subject, html, text } = await renderEmail(type, samples[type], options);

    expect(subject).not.toBe('');

    for (const part of [html, text]) {
      expect(part).toContain('GridX');
      expect(part).toContain('1 Test Street, Test City');
      expect(part).toContain('Manage notifications');
      expect(part).toContain('https://app.gridx.example/notifications');
    }
  });

  it.each(TYPES)('%s loads nothing from the network, so it cannot track opens', async (type) => {
    const { html } = await renderEmail(type, samples[type], options);

    expect(html).not.toMatch(/<(img|iframe|script|video|audio|object|embed)\b/i);
    expect(html).not.toMatch(/url\(|@import|\ssrc=|\sbackground=/i);
    expect(html).not.toMatch(/<link\b[^>]*href=/i);
  });

  it('adds the unsubscribe link to the footer when there is one', async () => {
    const unsubscribeUrl =
      'https://api.gridx.example/api/v1/notifications/unsubscribe?token=abc.def';
    const { html, text } = await renderEmail('trade.sold', samples['trade.sold'], {
      ...options,
      unsubscribeUrl,
    });

    expect(html).toContain(`href="${unsubscribeUrl}"`);
    expect(html).toContain('Unsubscribe from trading emails');
    expect(text).toContain(`Unsubscribe from trading emails ${unsubscribeUrl}`);
  });

  it('shows no unsubscribe link without one', async () => {
    const { html, text } = await renderEmail('trade.sold', samples['trade.sold'], options);

    expect(html).not.toContain('Unsubscribe');
    expect(text).not.toContain('Unsubscribe');
  });

  it('escapes event data instead of inserting it as HTML', async () => {
    const tradeId = '<img src="https://evil.example/x.gif"><script>alert(1)</script>';
    const sample = samples['trade.sold'] as Record<string, unknown>;

    const { html } = await renderEmail('trade.sold', { ...sample, tradeId }, options);

    expect(html).not.toMatch(/<img|<script/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('formats for the user locale', async () => {
    const { html, text } = await renderEmail('trade.sold', samples['trade.sold'], {
      ...options,
      locale: 'de-DE',
    });

    expect(html).toContain('lang="de-DE"');
    expect(text).toContain('0,25 AED/kWh');
  });

  it('rejects data that does not match the schema', async () => {
    await expect(renderEmail('trade.sold', {}, options)).rejects.toThrow(/expected/i);
  });
});
