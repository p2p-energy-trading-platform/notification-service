import { Button, Section, Text } from 'react-email';

import { Layout } from './layout.js';
import { theme } from './theme.js';

export interface SummaryItem {
  heading: string; // 'Energy sold'
  body: string; // 'You sold 4 kWh at 0.32 AED/kWh.'
}

export interface SummaryEmailProps {
  items: SummaryItem[];
  locale: string;
  buttonUrl: string;
  manageUrl: string;
  unsubscribe?: { url: string; label: string } | undefined;
  companyAddress: string;
}

export function summaryHeading(count: number): string {
  return `${count} new notifications`;
}

export function SummaryEmail({ items, buttonUrl, ...layout }: SummaryEmailProps) {
  return (
    <Layout
      {...layout}
      heading={summaryHeading(items.length)}
      preview={`${items[0]?.heading ?? ''} and ${items.length - 1} more`}
    >
      <Text
        className="gx-text-secondary"
        style={{
          margin: '0 0 20px',
          fontSize: '15px',
          lineHeight: '24px',
          color: theme.textSecondary,
        }}
      >
        A lot happened on your account, so we put it in one email.
      </Text>
      <Section
        className="gx-well"
        style={{
          margin: '0 0 24px',
          padding: '4px 16px',
          backgroundColor: theme.well,
          border: `1px solid ${theme.border}`,
          borderRadius: '8px',
        }}
      >
        {items.map((item, index) => (
          <Text
            key={index}
            style={{
              margin: 0,
              padding: '10px 0',
              fontSize: '14px',
              lineHeight: '20px',
              borderTop: index === 0 ? 'none' : `1px solid ${theme.border}`,
            }}
          >
            <strong className="gx-text-primary" style={{ color: theme.textPrimary }}>
              {item.heading}
            </strong>
            <br />
            <span className="gx-text-secondary" style={{ color: theme.textSecondary }}>
              {item.body}
            </span>
          </Text>
        ))}
      </Section>
      <Button
        href={buttonUrl}
        style={{
          padding: '13px 28px',
          backgroundColor: theme.accent,
          borderRadius: '8px',
          color: theme.accentText,
          fontSize: '15px',
          lineHeight: '20px',
          fontWeight: 600,
          textDecoration: 'none',
        }}
      >
        Open GridX
      </Button>
    </Layout>
  );
}
