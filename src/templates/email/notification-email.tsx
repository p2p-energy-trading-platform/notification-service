import { Button, Column, Row, Section, Text } from 'react-email';

import type { EmailContent } from '../define.js';
import { Layout } from './layout.js';
import { theme } from './theme.js';

export interface NotificationEmailProps {
  content: EmailContent;
  locale: string;
  buttonUrl: string;
  manageUrl: string;
  unsubscribe?: { url: string; label: string } | undefined;
  companyAddress: string;
}

const cell = { padding: '6px 0', fontSize: '14px', lineHeight: '20px' } as const;

export function NotificationEmail({ content, buttonUrl, ...layout }: NotificationEmailProps) {
  return (
    <Layout {...layout} heading={content.heading} preview={content.body}>
      <Text
        className="gx-text-secondary"
        style={{
          margin: '0 0 20px',
          fontSize: '15px',
          lineHeight: '24px',
          color: theme.textSecondary,
        }}
      >
        {content.body}
      </Text>
      <Section
        className="gx-well"
        style={{
          margin: '0 0 24px',
          padding: '10px 16px',
          backgroundColor: theme.well,
          border: `1px solid ${theme.border}`,
          borderRadius: '8px',
        }}
      >
        {content.details.map(({ label, value }) => (
          <Row key={label}>
            <Column
              className="gx-text-tertiary"
              style={{ ...cell, width: '35%', color: theme.textTertiary }}
            >
              {label}
            </Column>
            <Column
              className="gx-text-primary"
              align="right"
              style={{
                ...cell,
                fontWeight: 600,
                color: theme.textPrimary,
                wordBreak: 'break-word',
              }}
            >
              {value}
            </Column>
          </Row>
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
        {content.button.label}
      </Button>
    </Layout>
  );
}
